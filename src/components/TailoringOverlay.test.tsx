import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TailoringOverlay } from "./TailoringOverlay";

describe("TailoringOverlay", () => {
  it("renders nothing when closed", () => {
    expect(renderToStaticMarkup(<TailoringOverlay open={false} pct={10} phase="Reading…" markdown="" />)).toBe("");
  });

  it("shows the percentage, phase and the resume streaming in", () => {
    const html = renderToStaticMarkup(
      <TailoringOverlay open pct={62} phase="Rewriting your experience…" markdown={"# Jane Doe\n\n## Summary\nEngineer"} />,
    );
    expect(html).toContain("62");
    expect(html).toContain("Rewriting your experience…");
    expect(html).toContain("Jane Doe");
    expect(html).toContain('role="progressbar"');
  });

  it("shows a skeleton before the first tokens arrive", () => {
    const html = renderToStaticMarkup(<TailoringOverlay open pct={3} phase="Reading the job description…" markdown="" />);
    expect(html).toContain("Reading the job description…");
    expect(html).not.toContain("resume-doc");
  });
});
