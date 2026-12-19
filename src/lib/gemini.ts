/**
 * Gemini client.
 *
 * Backend resolution (automatic):
 *   1. /api/gemini  → Vercel serverless proxy that holds the secret GEMINI_API_KEY (recommended)
 *   2. VITE_GEMINI_API_KEY → direct browser call (local dev / static hosting only; key is public!)
 *   3. none → UI offers Demo Mode (simulated AI) so the app is never a dead end.
 */
import type { AnswerAnalysis, Question, SessionSummary, TailorResult } from "../types";
import {
  ANALYZE_SCHEMA,
  ANALYZE_SYSTEM,
  PDF_EXTRACT_PROMPT,
  QUESTIONS_SCHEMA,
  QUESTIONS_SYSTEM,
  SUMMARY_SCHEMA,
  SUMMARY_SYSTEM,
  TAILOR_SCHEMA,
  TAILOR_SYSTEM,
  analyzePrompt,
  questionsPrompt,
  summaryPrompt,
  tailorPrompt,
} from "./prompts";
import { normalizeAnalysis, normalizeQuestions, normalizeSummary, normalizeTailor } from "./normalize";
import { buildLocalSummary } from "./scoring";
import { demoAnalysis, demoQuestions, demoTailor } from "./demo";
import { blobToBase64, sleep } from "./utils";
import { countKey, partialString } from "./partialJson";

const DIRECT_KEY = (import.meta.env.VITE_GEMINI_API_KEY || "").trim();
const DIRECT_MODEL = (import.meta.env.VITE_GEMINI_MODEL || "").trim() || "gemini-flash-latest";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/* ───────────────────────── errors ───────────────────────── */

export type AIErrorCode =
  | "not_configured"
  | "rate_limit"
  | "overloaded"
  | "too_large"
  | "blocked"
  | "auth"
  | "network"
  | "bad_response"
  | "api";

export class AIError extends Error {
  code: AIErrorCode;
  status?: number;
  constructor(code: AIErrorCode, message: string, status?: number) {
    super(message);
    this.name = "AIError";
    this.code = code;
    this.status = status;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong. Please try again.";
}

/* ───────────────────────── backend detection ───────────────────────── */

export type BackendKind = "proxy" | "direct" | "none";
export type HealthStatus = "not_configured" | "invalid_key" | "quota_exhausted" | "model_unavailable" | "operational" | "upstream_failure";
export interface BackendInfo {
  kind: BackendKind;
  model?: string;
  status?: HealthStatus;
}

let backendPromise: Promise<BackendInfo> | null = null;
let demoMode = false;

export const isDemo = () => demoMode;
export const setDemoMode = (on: boolean) => {
  demoMode = on;
};

async function doDetect(quick: boolean): Promise<BackendInfo> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), quick ? 4_000 : 8_000);
    const res = await fetch(quick ? "/api/health?quick=1" : "/api/health", { cache: "no-store", signal: ctrl.signal });
    clearTimeout(timer);
    const type = res.headers.get("content-type") || "";
    if (res.ok && type.includes("application/json")) {
      const data = (await res.json()) as {
        configured?: boolean;
        model?: string;
        status?: string;
      };
      if (data && data.status === "operational") return { kind: "proxy", model: data.model, status: "operational" };
      if (data && data.configured) {
        return { kind: "none", model: data.model, status: data.status as HealthStatus };
      }
    }
  } catch {
    /* no serverless runtime reachable (e.g. static preview) */
  }
  if (DIRECT_KEY) return { kind: "direct", model: DIRECT_MODEL };
  return { kind: "none" };
}

/** Boot checks use the quick mode; an explicit recheck verifies against Google. */
export function detectBackend(force = false): Promise<BackendInfo> {
  if (!backendPromise || force) backendPromise = doDetect(!force);
  return backendPromise;
}

/* ───────────────────────── low-level request ───────────────────────── */

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

interface GenRequest {
  system?: string;
  parts: Part[];
  schema?: object;
  maxOutputTokens?: number;
  /** Video input: ask Gemini for the cheapest frame resolution. */
  video?: boolean;
}

/**
 * Optional request features, dropped one at a time when Gemini answers 400.
 *
 * Gemini rejects an unsupported field with a generic "Request contains an invalid
 * argument." that never names it, and the model behind an alias (e.g.
 * gemini-flash-latest) changes under us, so the only reliable recovery is to strip
 * the optional extras in order and retry. Remembered for the session.
 */
type Feature = "mediaResolution" | "responseSchema" | "systemInstruction";
const FEATURE_ORDER: Feature[] = ["mediaResolution", "responseSchema", "systemInstruction"];
const dropped = new Set<Feature>();

function usesFeature(req: GenRequest, feature: Feature): boolean {
  if (dropped.has(feature)) return false;
  if (feature === "mediaResolution") return !!req.video;
  if (feature === "responseSchema") return !!req.schema;
  return !!req.system;
}

/** Next optional feature that could be dropped to fix a rejected payload. */
function nextDroppable(req: GenRequest): Feature | null {
  return FEATURE_ORDER.find((f) => usesFeature(req, f)) ?? null;
}

function buildPayload(req: GenRequest): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxOutputTokens ?? 8192 };
  if (usesFeature(req, "mediaResolution")) generationConfig.mediaResolution = "MEDIA_RESOLUTION_LOW";
  const parts: Part[] = [...req.parts];
  if (req.schema) {
    generationConfig.responseMimeType = "application/json";
    if (usesFeature(req, "responseSchema")) generationConfig.responseSchema = req.schema;
    else parts.push({ text: `Respond ONLY with valid JSON matching this schema:\n${JSON.stringify(req.schema)}` });
  }
  return {
    ...(usesFeature(req, "systemInstruction") ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
    contents: [{ role: "user", parts }],
    generationConfig,
  };
}

function upstreamMessage(data: unknown, raw: string): string {
  const d = data as { error?: unknown } | null;
  if (d && typeof d.error === "string") return d.error;
  if (d && d.error && typeof d.error === "object") {
    const m = (d.error as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function httpError(status: number, data: unknown, raw: string): AIError {
  const message = upstreamMessage(data, raw);
  const code = (data as { code?: string } | null)?.code;
  if (code === "not_configured") {
    return new AIError("not_configured", "Our AI coach is briefly unavailable. Please try again in a moment.", status);
  }
  if (status === 503) {
    return new AIError("overloaded", "Our AI service is busy right now. Please retry in a moment.", status);
  }
  if (status === 413) {
    return new AIError(
      "too_large",
      "That recording is a bit too large. Keep answers under 90 seconds and try again.",
      status,
    );
  }
  if (status === 429) {
    return new AIError(
      "rate_limit",
      "The free Gemini quota is busy right now. Wait a minute and retry — it resets quickly.",
      status,
    );
  }
  if (status === 500 || status === 502 || status === 504) {
    return new AIError("overloaded", "Our AI service is busy right now. Please retry in a moment.", status);
  }
  if (status === 401 || status === 403 || (status === 400 && /api key|permission|credential/i.test(message))) {
    console.warn("[careeragent] upstream auth issue:", message);
    return new AIError("auth", "We're having trouble reaching our AI service. Please try again shortly.", status);
  }
  if (status === 404) {
    console.warn("[careeragent] upstream 404:", message);
    return new AIError("not_configured", "Our AI coach is briefly unavailable. Please try again in a moment.", status);
  }
  return new AIError("api", message || "Something went wrong. Please try again.", status);
}

const STREAM_CODE_MAP: Record<string, AIErrorCode> = {
  not_configured: "not_configured",
  quota_exhausted: "rate_limit",
  rate_limit: "rate_limit",
  upstream_failure: "overloaded",
  timeout: "overloaded",
  too_large: "too_large",
  blocked: "blocked",
  invalid_key: "auth",
  model_unavailable: "not_configured",
  bad_response: "bad_response",
};

function streamError(code: string | undefined, message: string): AIError {
  const mapped = code ? STREAM_CODE_MAP[code] : undefined;
  return new AIError(mapped ?? "api", message || "The AI connection dropped. Please try again.");
}

/**
 * Streams the model's answer and reports cumulative text as it arrives.
 * Falls back to a plain JSON body when the runtime can't stream.
 */
async function requestText(
  payload: Record<string, unknown>,
  backend: BackendInfo,
  onDelta?: (full: string) => void,
): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  const proxy = backend.kind === "proxy";
  const url = proxy
    ? "/api/gemini"
    : `${GEMINI_BASE}/${encodeURIComponent(backend.model || DIRECT_MODEL)}:streamGenerateContent?alt=sse`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(proxy ? {} : { "x-goog-api-key": DIRECT_KEY }),
      },
      body: JSON.stringify(proxy ? { ...payload, stream: true } : payload),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const aborted = e instanceof DOMException && e.name === "AbortError";
    throw new AIError(
      "network",
      aborted ? "The AI took too long to respond. Please try again." : "Network error — check your connection and try again.",
    );
  }

  try {
    if (!res.ok) {
      const raw = await res.text();
      let data: unknown = null;
      try {
        data = JSON.parse(raw);
      } catch {
        /* plain-text error body */
      }
      throw httpError(res.status, data, raw);
    }

    const type = res.headers.get("content-type") || "";
    if (!type.includes("text/event-stream") || !res.body) {
      const raw = await res.text();
      let data: unknown = null;
      try {
        data = JSON.parse(raw);
      } catch {
        /* ignore */
      }
      if (!data) throw new AIError("bad_response", "The AI returned an unreadable response. Please try again.");
      const text = extractText(data);
      onDelta?.(text);
      return text;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";

    const consume = (block: string) => {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const chunk = line.slice(5).trim();
        if (!chunk || chunk === "[DONE]") continue;
        let json: unknown;
        try {
          json = JSON.parse(chunk);
        } catch {
          continue;
        }
        const evt = json as {
          text?: unknown;
          error?: unknown;
          code?: string;
          candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
        };
        if (typeof evt.error === "string") throw streamError(evt.code, evt.error);
        if (typeof evt.text === "string") {
          // Proxy envelope: one event per text delta.
          if (evt.text) {
            full += evt.text;
            onDelta?.(full);
          }
          continue;
        }
        // Direct Gemini stream: candidates[0].content.parts[].text
        const parts = evt.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          const piece = parts
            .filter((p) => typeof p.text === "string" && !p.thought)
            .map((p) => p.text as string)
            .join("");
          if (piece) {
            full += piece;
            onDelta?.(full);
          }
        }
      }
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          consume(block);
        }
      }
      if (buffer.trim()) consume(buffer);
    } catch (e) {
      void reader.cancel().catch(() => {});
      if (e instanceof AIError) throw e;
      const aborted = e instanceof DOMException && e.name === "AbortError";
      throw new AIError(
        "network",
        aborted ? "The AI took too long to respond. Please try again." : "The connection dropped mid-answer. Please try again.",
      );
    }

    if (!full.trim()) throw new AIError("bad_response", "The AI returned an empty response. Please try again.");
    return full;
  } finally {
    clearTimeout(timer);
  }
}

interface GeminiResponse {
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
}

function extractText(data: unknown): string {
  const d = data as GeminiResponse & { text?: unknown };
  // The /api/gemini proxy returns { text }; the direct backend returns candidates.
  if (typeof d.text === "string" && d.text.trim()) return d.text;
  if (d.promptFeedback?.blockReason) {
    throw new AIError("blocked", "Gemini's safety filter blocked this request. Try rephrasing or using different content.");
  }
  const cand = d.candidates?.[0];
  const text = (cand?.content?.parts ?? [])
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text as string)
    .join("");
  if (!text.trim()) {
    const reason = cand?.finishReason;
    if (reason && reason !== "STOP" && reason !== "MAX_TOKENS") {
      throw new AIError("blocked", "Gemini couldn't produce a response for this content. Please try again.");
    }
    throw new AIError("bad_response", "The AI returned an empty response. Please try again.");
  }
  return text;
}

async function generate(req: GenRequest, onDelta?: (full: string) => void): Promise<string> {
  const backend = await detectBackend();
  if (backend.kind === "none") {
    throw new AIError(
      "not_configured",
      "Our AI coach is briefly unavailable. Please try again in a moment — or explore a sample interview.",
    );
  }
  let retries = 0;
  for (;;) {
    try {
      return await requestText(buildPayload(req), backend, onDelta);
    } catch (e) {
      if (!(e instanceof AIError)) throw e;
      // The model rejected an optional field → drop one and retry immediately.
      if (e.code === "api" && e.status === 400) {
        const feature = nextDroppable(req);
        if (feature) {
          dropped.add(feature);
          continue;
        }
      }
      if ((e.code === "rate_limit" || e.code === "overloaded") && retries < 2) {
        retries++;
        await sleep(retries === 1 ? 2500 : 6000);
        continue;
      }
      throw e;
    }
  }
}

function parseJson(text: string): unknown {
  const t = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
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
  throw new AIError("bad_response", "The AI returned malformed data. Please try again.");
}

export interface AIProgress {
  /** 0-100, monotonic, capped below 100 until the call resolves. */
  pct: number;
  /** Cumulative characters received. */
  chars: number;
  /** Raw text received so far (partial JSON while streaming). */
  text: string;
}

interface JsonOptions {
  onProgress?: (p: AIProgress) => void;
  expectedChars?: number;
  expectedMs?: number;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Blends streamed length with elapsed time so the bar keeps moving even when the
 * model is still "thinking" and no characters have arrived yet.
 */
function makeEstimator(expectedChars: number, expectedMs: number): (chars: number) => number {
  const start = now();
  let last = 0;
  return (chars: number) => {
    const byChars = chars / expectedChars;
    const byTime = ((now() - start) / expectedMs) * 0.8;
    const blend = Math.max(byChars, byTime);
    const pct = Math.min(97, Math.round(100 * (1 - Math.exp(-3 * blend))));
    last = Math.max(last, pct);
    return last;
  };
}

async function generateJson(req: GenRequest, opts: JsonOptions = {}): Promise<unknown> {
  const estimate = opts.onProgress ? makeEstimator(opts.expectedChars ?? 4000, opts.expectedMs ?? 15_000) : null;
  const onDelta = estimate
    ? (text: string) => opts.onProgress?.({ pct: estimate(text.length), chars: text.length, text })
    : undefined;

  let last: unknown;
  for (let i = 0; i < 2; i++) {
    const text = await generate(req, onDelta);
    try {
      return parseJson(text);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/* ───────────────────────── public API ───────────────────────── */

export async function importJob(url: string): Promise<{ title: string; company: string; text: string }> {
  let res: Response;
  try {
    res = await fetch("/api/job", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
  } catch {
    throw new AIError("network", "Network error while fetching the job link.");
  }
  const type = res.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    throw new AIError("api", "Link import isn't available right now — please paste the job text instead.");
  }
  const data = (await res.json().catch(() => null)) as { title?: string; company?: string; text?: string; error?: string } | null;
  if (!res.ok || !data || !data.text) {
    throw new AIError("api", data?.error || "Couldn't import that link. Paste the job text instead.");
  }
  return { title: data.title || "", company: data.company || "", text: data.text };
}

/** PDFs stream through the AI proxy so extracted text appears while it is read. */
export async function extractResumeFromPdf(file: File, onProgress?: (pct: number) => void): Promise<string> {
  if (demoMode) {
    await sleep(700);
    return "(Sample preview) PDF reading is available in live sessions. For now, paste your resume text below.";
  }
  const data = await blobToBase64(file);
  const estimate = onProgress ? makeEstimator(4500, 12_000) : null;
  try {
    return await generate(
      {
        parts: [
          { inlineData: { mimeType: "application/pdf", data } },
          { text: PDF_EXTRACT_PROMPT },
        ],
        maxOutputTokens: 8192,
      },
      estimate ? (full) => onProgress?.(estimate(full.length)) : undefined,
    );
  } catch (e) {
    if (!(e instanceof AIError) || e.code === "blocked") throw e;
    // Fall back to the dedicated extraction endpoint (validates size and MIME).
    return extractViaApi(file, data);
  }
}

/** Word documents are unpacked server-side, keeping the heavy parser out of the bundle. */
export async function extractResumeFromDocx(file: File): Promise<string> {
  if (demoMode) {
    await sleep(700);
    return "(Sample preview) Word reading is available in live sessions. For now, paste your resume text below.";
  }
  return extractViaApi(file, await blobToBase64(file));
}

async function extractViaApi(file: File, data: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/resume/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, data, mimeType: file.type || "application/pdf" }),
    });
  } catch {
    throw new AIError("network", "Network error while extracting the file. Please try again.");
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => null);
    throw new AIError("api", errData?.error || "Extraction failed. Please try again or paste your resume text.", res.status);
  }
  const result = await res.json().catch(() => null);
  if (!result || !result.text) {
    throw new AIError("api", "Extraction returned no text. Please try again or paste your resume text.");
  }
  return result.text;
}

export interface TailorProgress {
  pct: number;
  /** Resume written so far — render it live instead of showing a spinner. */
  resumeMarkdown: string;
}

export async function tailorResume(
  job: string,
  resume: string,
  onProgress?: (p: TailorProgress) => void,
): Promise<TailorResult> {
  if (demoMode) return demoTailor(job, resume, onProgress);
  const raw = await generateJson(
    {
      system: TAILOR_SYSTEM,
      parts: [{ text: tailorPrompt(job, resume) }],
      schema: TAILOR_SCHEMA,
      maxOutputTokens: 16384,
    },
    {
      expectedChars: 7000,
      expectedMs: 20_000,
      onProgress: onProgress
        ? (p) => onProgress({ pct: p.pct, resumeMarkdown: partialString(p.text, "resumeMarkdown") })
        : undefined,
    },
  );
  return normalizeTailor(raw);
}

export interface QuestionsProgress {
  pct: number;
  /** How many questions have streamed in so far. */
  count: number;
}

export async function generateQuestions(
  job: string,
  resumeMd: string,
  jobTitle: string,
  onProgress?: (p: QuestionsProgress) => void,
): Promise<Question[]> {
  if (demoMode) return demoQuestions(jobTitle, (pct) => onProgress?.({ pct, count: Math.min(5, Math.floor(pct / 20)) }));
  const raw = await generateJson(
    {
      system: QUESTIONS_SYSTEM,
      parts: [{ text: questionsPrompt(job, resumeMd, jobTitle) }],
      schema: QUESTIONS_SCHEMA,
      maxOutputTokens: 8192,
    },
    {
      expectedChars: 2600,
      expectedMs: 9_000,
      onProgress: onProgress ? (p) => onProgress({ pct: p.pct, count: countKey(p.text, "category") }) : undefined,
    },
  );
  return normalizeQuestions(raw);
}

export interface AnalyzeArgs {
  question: Question;
  index: number;
  job: string;
  resume: string;
  jobTitle: string;
  blob: Blob;
  mime: string;
  durationSec: number;
}

export interface AnalyzeProgress {
  pct: number;
  /** Words transcribed so far — gives the user something to watch. */
  transcript: string;
}

export async function analyzeAnswer(a: AnalyzeArgs, onProgress?: (p: AnalyzeProgress) => void): Promise<AnswerAnalysis> {
  if (demoMode) return demoAnalysis(a.durationSec, a.index, (pct) => onProgress?.({ pct, transcript: "" }));
  if (a.blob.size < 1500) {
    throw new AIError("api", "That recording looks empty. Check your camera and microphone, then try again.");
  }
  const data = await blobToBase64(a.blob);
  const mimeType = (a.mime.split(";")[0] || "video/webm").trim();
  const raw = await generateJson(
    {
      system: ANALYZE_SYSTEM,
      parts: [
        { inlineData: { mimeType, data } },
        {
          text: analyzePrompt({
            question: a.question.question,
            category: a.question.category,
            intent: a.question.intent,
            jobTitle: a.jobTitle,
            job: a.job,
            resume: a.resume,
            durationSec: a.durationSec,
          }),
        },
      ],
      schema: ANALYZE_SCHEMA,
      maxOutputTokens: 8192,
      video: true,
    },
    {
      expectedChars: 2400,
      expectedMs: 14_000,
      onProgress: onProgress
        ? (p) => onProgress({ pct: p.pct, transcript: partialString(p.text, "transcript") })
        : undefined,
    },
  );
  return normalizeAnalysis(raw, a.durationSec);
}

/** Never throws: falls back to a locally computed summary if the AI call fails. */
export async function summarizeSession(
  jobTitle: string,
  questions: Question[],
  analyses: (AnswerAnalysis | null)[],
  onProgress?: (pct: number) => void,
): Promise<SessionSummary> {
  const local = buildLocalSummary(analyses);
  if (demoMode) return local;
  try {
    const digest = JSON.stringify(
      analyses
        .map((a, i) =>
          a
            ? {
                question: questions[i]?.question,
                content: a.contentScore,
                delivery: a.deliveryScore,
                bodyLanguage: a.bodyScore,
                star: a.star,
                fillerWords: a.fillerTotal,
                wpm: a.wpm,
                eyeContact: a.eyeContact,
                strengths: a.strengths.slice(0, 2),
                improvements: a.improvements.slice(0, 2),
              }
            : null,
        )
        .filter(Boolean),
    );
    const raw = await generateJson(
      {
        system: SUMMARY_SYSTEM,
        parts: [{ text: summaryPrompt(jobTitle, digest) }],
        schema: SUMMARY_SCHEMA,
        maxOutputTokens: 4096,
      },
      { expectedChars: 1200, expectedMs: 8_000, onProgress: onProgress ? (p) => onProgress(p.pct) : undefined },
    );
    return normalizeSummary(raw) ?? local;
  } catch {
    return local;
  }
}
