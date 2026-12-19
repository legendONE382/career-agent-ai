/**
 * Vercel Serverless Function — secure Gemini proxy.
 *
 * The browser POSTs a Gemini `generateContent` payload here; the function adds the
 * secret GEMINI_API_KEY (never shipped to the client) and forwards it to Google.
 *
 * Hardened with:
 *   - Same-origin check
 *   - Per-IP rate limiting
 *   - Strict payload validation (allow-listed media types, size caps)
 *   - Bounded retries with exponential backoff
 *   - Explicit request timeouts
 *   - Consistent JSON error responses (never exposes the API key)
 */
import type { ServerResponse } from "node:http";
import {
  send,
  readRequestBody,
  type Req,
  isObj,
  HttpError,
  rateLimit,
  originAllowed,
  fetchWithTimeout,
  mapGeminiHttpError,
  makeGeminiError,
  isGeminiError,
  type GeminiErrorCode,
} from "./core.js";

const DEFAULT_MODEL = "gemini-flash-latest";
const GEMINI_BASE = (
  process.env.GEMINI_API_BASE || "https://generativelanguage.googleapis.com/v1beta/models"
).replace(/\/$/, "");
const MAX_BODY_BYTES = 4_400_000; // Vercel's request body limit is 4.5 MB
const MAX_ATTEMPTS = 8;
const FIRST_TIMEOUT_MS = 45_000;
const FALLBACK_TIMEOUT_MS = 12_000;
const MODEL_LIST_TIMEOUT_MS = 6_000;
const REQUEST_BUDGET_MS = 55_000;
// Streaming: give up on a model that hasn't produced a token quickly (a stalled
// model otherwise costs the user the whole request), but let a model that is
// actively talking finish.
const STREAM_FIRST_BYTE_MS = 12_000;
const STREAM_IDLE_MS = 20_000;
const DEFAULT_FALLBACK_MODELS = [
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
];

const ALLOWED_MIME =
  /^(video\/(webm|mp4)|image\/(png|jpeg|webp)|audio\/(webm|mp4|mpeg|wav|x-wav|ogg)|application\/pdf)$/;

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

interface GenRequestBody {
  contents?: unknown;
  systemInstruction?: unknown;
  generationConfig?: unknown;
  stream?: unknown;
}

interface GeminiCandidate {
  finishReason?: string;
  content?: { parts?: { text?: string; thought?: boolean }[] };
}

interface GeminiResponse {
  promptFeedback?: { blockReason?: string };
  candidates?: GeminiCandidate[];
}

/** Validate the incoming generateContent payload shape. */
function validatePayload(body: GenRequestBody): string | null {
  if (body.stream !== undefined && typeof body.stream !== "boolean") return "Invalid request.";
  const { contents } = body;
  if (!Array.isArray(contents) || contents.length === 0 || contents.length > 4) return "Invalid request.";
  for (const item of contents) {
    if (!isObj(item) || !Array.isArray(item.parts) || item.parts.length === 0 || item.parts.length > 8) {
      return "Invalid request.";
    }
    for (const part of item.parts) {
      if (!isObj(part)) return "Invalid request.";
      if (typeof part.text === "string") {
        if (part.text.length > 80_000) return "Request text is too long.";
      } else if (isObj(part.inlineData)) {
        const mime = String(part.inlineData.mimeType || "").split(";")[0].trim();
        const data = part.inlineData.data;
        if (!ALLOWED_MIME.test(mime)) return "Unsupported media type.";
        if (typeof data !== "string" || data.length === 0 || data.length > 4_200_000) {
          return "Media payload is too large.";
        }
      } else {
        return "Invalid request.";
      }
    }
  }
  if (body.systemInstruction !== undefined && JSON.stringify(body.systemInstruction).length > 25_000) {
    return "Invalid request.";
  }
  if (body.generationConfig !== undefined && (!isObj(body.generationConfig) || JSON.stringify(body.generationConfig).length > 30_000)) {
    return "Invalid request.";
  }
  return null;
}

/**
 * Optional generationConfig fields, dropped in order when Gemini answers 400.
 * Gemini never says which field it rejected ("Request contains an invalid
 * argument."), so stripping them one at a time is the only reliable recovery.
 */
const STRIP_ORDER = ["thinkingConfig", "mediaResolution", "responseSchema"] as const;

/** Optional fields actually present in this payload, in strip order. */
function optionalFieldsIn(payload: Record<string, unknown>): string[] {
  const gc = isObj(payload.generationConfig) ? payload.generationConfig : {};
  return STRIP_ORDER.filter((field) => field in gc);
}

function stripOptionalFields(payload: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  if (!fields.length || !isObj(payload.generationConfig)) return payload;
  const generationConfig = { ...payload.generationConfig };
  for (const field of fields) delete generationConfig[field];
  return { ...payload, generationConfig };
}

function buildPayload(body: GenRequestBody): Record<string, unknown> {
  const payload: Record<string, unknown> = { contents: body.contents };
  if (body.systemInstruction) payload.systemInstruction = body.systemInstruction;
  if (isObj(body.generationConfig)) {
    const gc = { ...body.generationConfig };
    if (typeof gc.maxOutputTokens === "number") gc.maxOutputTokens = Math.min(gc.maxOutputTokens, 32768);
    payload.generationConfig = gc;
  }
  return payload;
}

function extractText(data: unknown): string {
  const d = data as GeminiResponse;
  if (d.promptFeedback?.blockReason) {
    throw makeGeminiError("blocked", "Gemini's safety filter blocked this request. Try rephrasing.");
  }
  const cand = d.candidates?.[0];
  const text = (cand?.content?.parts ?? [])
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text as string)
    .join("");
  if (!text.trim()) {
    const reason = cand?.finishReason;
    if (reason && reason !== "STOP" && reason !== "MAX_TOKENS") {
      throw makeGeminiError("blocked", "Gemini couldn't produce a response for this content. Please try again.");
    }
    throw makeGeminiError("bad_response", "The AI returned an empty response. Please try again.");
  }
  return text;
}

function parseJsonText(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    /* try to salvage */
  }
  const s = t.indexOf("{");
  const e = t.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try {
      return JSON.parse(t.slice(s, e + 1));
    } catch {
      /* fall through */
    }
  }
  throw makeGeminiError("bad_response", "The AI returned malformed data. Please try again.");
}

interface ModelAttempt {
  ok: boolean;
  text?: string;
  status?: number;
  code?: GeminiErrorCode;
  message?: string;
  detail?: string;
  /** Streaming response headers were already sent, so no other model can be tried. */
  started?: boolean;
}

function uniqueModels(models: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of models) {
    const name = raw.trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function scoreModel(name: string): number {
  let score = 0;
  if (/flash-lite/.test(name)) score += 120;
  else if (/flash/.test(name)) score += 110;
  else if (/pro/.test(name)) score += 60;
  if (/-latest$/.test(name)) score += 10;
  if (/preview|exp|experimental|thinking|image|tts|audio|live|embedding|veo|imagen/.test(name)) score -= 200;
  return score;
}

async function listFallbackModels(key: string): Promise<string[]> {
  try {
    const upstream = await fetchWithTimeout(
      `${GEMINI_BASE}?pageSize=1000`,
      { headers: { "x-goog-api-key": key } },
      MODEL_LIST_TIMEOUT_MS,
    );
    if (!upstream.ok) return [];
    const data = (await upstream.json()) as {
      models?: { name?: string; supportedGenerationMethods?: string[] }[];
    };
    const names = (data.models ?? [])
      .filter(
        (m) =>
          typeof m.name === "string" &&
          (!m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent")),
      )
      .map((m) => m.name!.replace(/^models\//, ""))
      .filter((n) => /flash/i.test(n) && !/embedding|imagen|veo|aqa|learnlm|tts|image|audio|live/i.test(n));
    return uniqueModels(names.sort((a, b) => scoreModel(b) - scoreModel(a)));
  } catch {
    return [];
  }
}

async function callModel(
  key: string,
  model: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<ModelAttempt> {
  try {
    const upstream = await fetchWithTimeout(
      `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(payload),
      },
      timeoutMs,
    );

    const raw = await upstream.text();
    if (!upstream.ok) {
      const mapped = mapGeminiHttpError(upstream.status, null, raw);
      return {
        ok: false,
        status: upstream.status,
        code: mapped.code,
        message: mapped.message,
        detail: raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300),
      };
    }

    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return {
        ok: false,
        status: 502,
        code: "bad_response",
        message: "The AI returned an unreadable response. Please try again.",
        detail: "unparseable response",
      };
    }
    if (!data) {
      return {
        ok: false,
        status: 502,
        code: "bad_response",
        message: "The AI returned an empty response. Please try again.",
        detail: "empty response",
      };
    }

    try {
      return { ok: true, text: extractText(data) };
    } catch (err) {
      if (isGeminiError(err)) {
        return {
          ok: false,
          status: err.status ?? 502,
          code: err.code,
          message: err.message,
          detail: err.message,
        };
      }
      throw err;
    }
  } catch (err) {
    if (isGeminiError(err)) {
      return { ok: false, status: err.status ?? 502, code: err.code, message: err.message, detail: err.message };
    }
    const errName =
      typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
    const errMessage = err instanceof Error ? err.message : String(err);
    const timedOut =
      errName === "TimeoutError" || errName === "AbortError" || /timed? ?out|aborted/i.test(errMessage);
    return {
      ok: false,
      status: timedOut ? 504 : 502,
      code: timedOut ? "timeout" : "upstream_failure",
      message: timedOut
        ? "Gemini request timed out."
        : "We couldn't reach our AI service. Please try again in a moment.",
      detail: errMessage,
    };
  }
}

/* ───────────────────────── streaming (SSE) ───────────────────────── */

function sseEvent(res: ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function openSse(res: ServerResponse) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  (res as ServerResponse & { flushHeaders?: () => void }).flushHeaders?.();
}

/** Pull the visible text out of one SSE block, ignoring thinking parts. */
function textFromSseBlock(block: string): string {
  let out = "";
  for (const line of block.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch {
      continue;
    }
    const d = json as GeminiResponse;
    if (d.promptFeedback?.blockReason) {
      throw makeGeminiError("blocked", "Gemini's safety filter blocked this request. Try rephrasing.");
    }
    const cand = d.candidates?.[0];
    for (const part of cand?.content?.parts ?? []) {
      if (typeof part.text === "string" && !part.thought) out += part.text;
    }
  }
  return out;
}

/**
 * Streams a model's output to the client as it arrives.
 *
 * Nothing is written until the first token lands, so a model that connects and
 * then stalls can still be abandoned for the next one — committing early would
 * trade a fast fallback for a long wait. After the first token the response is
 * committed and failures end the stream with an error event.
 */
async function streamModel(
  key: string,
  model: string,
  payload: Record<string, unknown>,
  res: ServerResponse,
  timeoutMs: number,
): Promise<ModelAttempt> {
  const ctrl = new AbortController();
  let idle = setTimeout(() => ctrl.abort(), STREAM_FIRST_BYTE_MS);
  const total = setTimeout(() => ctrl.abort(), timeoutMs);
  let started = false;
  let full = "";

  // Only real output counts as progress: keepalive comments and thinking parts
  // must not hold the connection open past the first-byte budget.
  const emit = (text: string) => {
    if (!text) return;
    if (!started) {
      openSse(res);
      started = true;
    }
    full += text;
    sseEvent(res, { text });
    clearTimeout(idle);
    idle = setTimeout(() => ctrl.abort(), STREAM_IDLE_MS);
  };

  // Stop paying for tokens as soon as the browser goes away.
  const onClose = () => {
    if (!res.writableEnded) ctrl.abort();
  };
  if (typeof res.on === "function") res.on("close", onClose);

  try {
    const upstream = await fetch(`${GEMINI_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });

    if (!upstream.ok) {
      const raw = await upstream.text();
      const mapped = mapGeminiHttpError(upstream.status, null, raw);
      return {
        ok: false,
        status: upstream.status,
        code: mapped.code,
        message: mapped.message,
        detail: raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300),
      };
    }
    if (!upstream.body) {
      return { ok: false, status: 502, code: "bad_response", message: "The AI returned an empty response. Please try again." };
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        emit(textFromSseBlock(block));
      }
    }
    if (buffer.trim()) emit(textFromSseBlock(buffer));

    if (!full.trim()) {
      // Nothing usable arrived; let the caller try another model.
      if (!started) {
        return { ok: false, status: 502, code: "bad_response", message: "The AI returned an empty response." };
      }
      sseEvent(res, { error: "The AI returned an empty response. Please try again.", code: "bad_response" });
      res.end();
      return { ok: false, started: true, status: 502, code: "bad_response", message: "Empty response." };
    }

    sseEvent(res, { done: true });
    res.end();
    return { ok: true, text: full, started: true };
  } catch (err) {
    const errName =
      typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
    const errMessage = err instanceof Error ? err.message : String(err);
    const timedOut = errName === "TimeoutError" || errName === "AbortError" || /timed? ?out|aborted/i.test(errMessage);
    const failure: ModelAttempt = {
      ok: false,
      status: timedOut ? 504 : 502,
      code: timedOut ? "timeout" : "upstream_failure",
      message: timedOut
        ? started
          ? "The AI took too long to respond."
          : "The AI didn't start answering in time."
        : "We couldn't reach our AI service. Please try again.",
      detail: errMessage,
      started,
    };
    if (started) {
      try {
        sseEvent(res, { error: failure.message, code: failure.code });
        res.end();
      } catch {
        /* client already gone */
      }
    }
    return failure;
  } finally {
    clearTimeout(idle);
    clearTimeout(total);
    if (typeof res.off === "function") res.off("close", onClose);
  }
}

export default async function handler(req: Req, res: ServerResponse) {
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return send(res, 405, { error: "Method not allowed.", code: "method_not_allowed" });
    }
    if (!originAllowed(req)) return send(res, 403, { error: "Request not allowed.", code: "forbidden" });
    if (!rateLimit(req, res, 40)) return;

    const key = (process.env.GEMINI_API_KEY || "").trim();
    if (!key) {
      return send(res, 503, {
        error: "Our AI coach is briefly unavailable. Please try again in a moment.",
        code: "not_configured",
      });
    }

    let body: unknown;
    try {
      body = await readRequestBody(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message, code: err.code });
      return send(res, 400, { error: "Invalid request body.", code: "bad_request" });
    }
    if (!isObj(body)) return send(res, 400, { error: "Invalid request.", code: "bad_request" });

    const invalid = validatePayload(body as GenRequestBody);
    if (invalid) return send(res, 400, { error: invalid, code: "bad_request" });

    const configured = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
    const wantsStream = (body as GenRequestBody).stream === true;
    const payload = buildPayload(body as GenRequestBody);
    const deadline = Date.now() + REQUEST_BUDGET_MS;

    let candidates = uniqueModels([configured, ...DEFAULT_FALLBACK_MODELS]);
    let discovery: Promise<string[]> | null = null;
    const discover = () => (discovery ??= listFallbackModels(key));
    let last: ModelAttempt | null = null;
    let best: ModelAttempt | null = null;
    const rank = (s?: number) => (s === 429 ? 4 : s === 503 ? 3 : s === 504 ? 2 : s === 502 ? 1 : 0);
    const attempts: { model: string; status?: number; code?: GeminiErrorCode; detail?: string }[] = [];

    let modelIndex = 0;
    const strippable = optionalFieldsIn(payload);
    let stripped = 0;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < 3_000) break;

      if (modelIndex >= candidates.length) {
        if (!discovery) break;
        const available = await discovery;
        discovery = null;
        candidates = uniqueModels([configured, ...DEFAULT_FALLBACK_MODELS, ...available]).slice(0, MAX_ATTEMPTS);
        if (modelIndex >= candidates.length) break;
      }

      const model = candidates[modelIndex];
      // A stream that starts is allowed to finish; a moment of silence is what kills it.
      const timeoutMs = wantsStream
        ? remaining
        : Math.min(modelIndex === 0 ? FIRST_TIMEOUT_MS : FALLBACK_TIMEOUT_MS, remaining);
      if (timeoutMs < 3_000) break;

      const attemptPayload = stripOptionalFields(payload, strippable.slice(0, stripped));
      const result = wantsStream
        ? await streamModel(key, model, attemptPayload, res, timeoutMs)
        : await callModel(key, model, attemptPayload, timeoutMs);

      if (result.ok) {
        // Streaming already wrote and closed the response.
        return wantsStream ? undefined : send(res, 200, { text: result.text });
      }
      // Headers are committed once streaming starts; the error was sent inline.
      if (result.started) return undefined;

      last = result;
      if (!best || rank(result.status) > rank(best.status)) best = result;
      attempts.push({ model, status: result.status, code: result.code, detail: result.detail });

      // Auth failures won't be fixed by another model or a smaller payload.
      if (result.status === 401 || result.status === 403) break;

      // A rejected field is worth one retry per optional field, same model.
      if (result.status === 400) {
        if (stripped < strippable.length) {
          stripped++;
          continue;
        }
        break;
      }

      modelIndex++;
      // Warm the model list in the background so a later retry never waits on it.
      if (modelIndex === 1) void discover();
    }

    // Prefer the most actionable failure (503/429 over 404/502). Keep a
    // payload/auth rejection as-is so the client can fix or stop retrying.
    const reject = last && (last.status === 400 || last.status === 401 || last.status === 403);
    const finalError = reject ? last : best ?? last;
    if (finalError) {
      return send(res, finalError.status ?? 502, {
        error: finalError.message ?? "Our AI service is busy right now. Please try again in a moment.",
        code: finalError.code ?? "upstream_failure",
        attempts,
      });
    }

    return send(res, 503, {
      error: "Our AI coach is briefly unavailable. Please try again in a moment.",
      code: "upstream_failure",
      attempts,
    });
  } catch (err) {
    return send(res, 500, { error: "Unexpected server error. Please try again.", code: "internal_error" });
  }
}
