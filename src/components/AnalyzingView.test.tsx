import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnswerAnalysis, AnswerRecord, Question } from "../types";
import { AnalyzingView } from "./AnalyzingView";

const questions: Question[] = [1, 2, 3, 4].map((i) => ({
  id: i,
  category: "Behavioral",
  question: `Question ${i}?`,
  intent: "Checks depth",
  keyPoints: ["a", "b", "c"],
}));

const noop = () => {};

function record(partial: Partial<AnswerRecord>): AnswerRecord {
  return {
    questionId: 1,
    blob: new Blob(),
    mime: "video/webm",
    durationSec: 60,
    status: "analyzing",
    ...partial,
  };
}

describe("AnalyzingView", () => {
  it("shows a weighted overall percentage and per-answer progress", () => {
    const answers = [
      record({ status: "analyzing", progress: 50 }),
      record({ status: "done", analysis: { overall: 82 } as AnswerAnalysis }),
    ];
    const html = renderToStaticMarkup(
      <AnalyzingView questions={questions} answers={answers} finalizing={false} onRetry={noop} onContinue={noop} onStartOver={noop} />,
    );
    expect(html).toContain("38"); // (50 + 100 + 0 + 0) / 4
    expect(html).toContain("1/4 analysed");
    expect(html).toContain("Analysing video &amp; audio");
    expect(html).toContain("82");
  });

  it("renders the live transcript while the AI listens", () => {
    const html = renderToStaticMarkup(
      <AnalyzingView
        questions={questions}
        answers={[record({ progress: 42, liveTranscript: "So at my last job we" })]}
        finalizing={false}
        onRetry={noop}
        onContinue={noop}
        onStartOver={noop}
      />,
    );
    expect(html).toContain("So at my last job we");
    expect(html).toContain("42%");
  });

  it("offers retry and continue when an answer fails", () => {
    const onRetry = vi.fn();
    const answers = [
      record({ status: "done", analysis: { overall: 70 } as AnswerAnalysis }),
      record({ status: "error", error: "The AI took too long to respond." }),
    ];
    const html = renderToStaticMarkup(
      <AnalyzingView questions={questions} answers={answers} finalizing={false} onRetry={onRetry} onContinue={noop} onStartOver={noop} />,
    );
    expect(html).toContain("Retry");
    expect(html).toContain("Continue with 1 analysed answer");
    expect(html).toContain("The AI took too long to respond.");
  });

  it("handles missing recordings without crashing", () => {
    const html = renderToStaticMarkup(
      <AnalyzingView questions={questions} answers={[]} finalizing={false} onRetry={noop} onContinue={noop} onStartOver={noop} />,
    );
    expect(html).toContain("No recording for this question.");
  });
});
