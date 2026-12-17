import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const origFetch = globalThis.fetch;

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

/** Builds the SSE stream the proxy relays: one event per text delta. */
function sseResponse(deltas: string[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const delta of deltas) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text: delta })}\n\n`));
      }
      controller.enqueue(encoder.encode('data: {"done":true}\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function splitEvery(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function healthOk() {
  return jsonResponse({ configured: true, status: "operational", model: "gemini-flash-latest" });
}

describe("gemini client", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn(async (url: unknown) =>
      String(url).includes("/api/health") ? healthOk() : jsonResponse({ error: "unexpected" }, 500),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.stubGlobal("fetch", origFetch);
    vi.restoreAllMocks();
  });

  it("streams tailoring progress with the resume text as it arrives", async () => {
    const payload = JSON.stringify({
      resumeMarkdown: "# Jane Doe\n## Summary\nFrontend engineer who ships measurable, accessible interfaces for large data products and mentors the team.",
      jobTitle: "Senior Engineer",
      company: "Acme",
      atsBefore: 42,
      atsAfter: 88,
      matchedKeywords: ["React"],
      addedKeywords: ["TypeScript"],
      missingSkills: [],
      changes: ["Rewrote the summary"],
    });

    const tailorResponse = sseResponse(splitEvery(payload, 40));
    fetchMock.mockImplementation(async (url: unknown) =>
      String(url).includes("/api/health") ? healthOk() : tailorResponse,
    );

    const { tailorResume } = await import("./gemini");
    const seen: { pct: number; resumeMarkdown: string }[] = [];
    const result = await tailorResume("job text", "resume text", (p) => seen.push(p));

    expect(result.jobTitle).toBe("Senior Engineer");
    expect(result.atsAfter).toBe(88);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.some((p) => p.resumeMarkdown.includes("Jane Doe"))).toBe(true);
    // Progress is monotonic and only completes when the call resolves.
    expect(seen.at(-1)!.pct).toBeGreaterThan(5);
    for (let i = 1; i < seen.length; i++) expect(seen[i].pct).toBeGreaterThanOrEqual(seen[i - 1].pct);

    const call = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/gemini")!;
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body.stream).toBe(true);
    // Keep the payload to fields every model accepts: a rejected optional field
    // is a hard 400, and thinking options differ per model family.
    expect(body.generationConfig.thinkingConfig).toBeUndefined();
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseSchema).toBeTruthy();
  });

  it("accepts a whole JSON body when the runtime cannot stream", async () => {
    const questions = [1, 2, 3].map((i) => ({
      category: "Technical",
      question: `Question number ${i} about the target role`,
      intent: "Checks depth",
      keyPoints: ["a", "b", "c"],
    }));
    fetchMock.mockImplementation(async (url: unknown) =>
      String(url).includes("/api/health")
        ? healthOk()
        : jsonResponse({ text: JSON.stringify({ questions }) }),
    );

    const { generateQuestions } = await import("./gemini");
    const seen: { pct: number; count: number }[] = [];
    const result = await generateQuestions("job", "resume", "Engineer", (p) => seen.push(p));

    expect(result).toHaveLength(3);
    expect(result[0].category).toBe("Technical");
    expect(seen.at(-1)!.count).toBe(3);
  });

  it("reports a stream error event as an AIError", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"error":"The AI returned malformed data.","code":"bad_response"}\n\n'));
        controller.close();
      },
    });
    fetchMock.mockImplementation(async (url: unknown) =>
      String(url).includes("/api/health")
        ? healthOk()
        : new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );

    const { generateQuestions, AIError } = await import("./gemini");
    await expect(generateQuestions("job", "resume", "Engineer")).rejects.toBeInstanceOf(AIError);
  });

  it("detects the proxy backend with the quick health check", async () => {
    const { detectBackend } = await import("./gemini");
    const info = await detectBackend();
    expect(info.kind).toBe("proxy");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/health?quick=1");
  });

  it("uses the verified health endpoint on an explicit recheck", async () => {
    const { detectBackend } = await import("./gemini");
    await detectBackend(true);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/health");
  });
});
