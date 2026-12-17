import { describe, expect, it } from "vitest";
import { buildResumePdf } from "./pdf";

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

const SAMPLE = `# Jordan Rivera
jordan.rivera@email.com · (555) 013-2288 · Austin, TX · github.com/jrivera

## Summary
Results-driven professional targeting the Senior Frontend Engineer role — shipping measurable improvements.

## Experience
### Front-End Developer — BrightPath Software, Austin TX (2021 – Present)
- Built customer dashboard in **React and TypeScript** used by 40k monthly users
- Cut page load time by 38% by splitting bundles and lazy loading charts

## Skills
React, TypeScript, JavaScript, Vue, GraphQL, Jest, Cypress, GitHub Actions, HTML, CSS, Recharts`;

describe("buildResumePdf", () => {
  const bytes = buildResumePdf(SAMPLE, "Jordan Rivera — Resume");
  const text = latin1(bytes);

  it("produces a valid PDF envelope", () => {
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Type /Catalog");
    expect(text).toContain("/Type /Pages");
  });

  it("points startxref at the xref table and every entry at its object", () => {
    const startxref = Number(/startxref\s+(\d+)/.exec(text)?.[1]);
    expect(text.slice(startxref, startxref + 4)).toBe("xref");

    const [, size] = /\/Size (\d+)/.exec(text) ?? [];
    const count = Number(size);
    expect(count).toBeGreaterThan(8);

    const entries = text
      .slice(startxref)
      .split("\n")
      .filter((line) => /^\d{10} \d{5} [nf]\r?$/.test(line));
    expect(entries).toHaveLength(count);
    for (let i = 1; i < count; i++) {
      const offset = Number(entries[i].slice(0, 10));
      expect(offset).toBeGreaterThan(0);
      expect(text.slice(offset, offset + `${i} 0 obj`.length)).toBe(`${i} 0 obj`);
    }
  });

  it("keeps the resume text extractable and escapes PDF syntax", () => {
    expect(text).toContain("(Jordan Rivera)");
    expect(text).toContain("(React and TypeScript)");
    expect(text).toContain("\\(555\\) 013-2288");
  });

  it("encodes typographic characters for WinAnsi", () => {
    expect(text).toContain("\\227"); // em dash
    expect(text).toContain("\\226"); // en dash
    expect(text).toContain("\\267"); // middle dot
    expect(text).toContain("\\225"); // bullet glyph
  });

  it("paginates long resumes", () => {
    const long = `${SAMPLE}\n\n${Array.from({ length: 90 }, (_, i) => `- Achievement number ${i + 1} with a measurable result attached`).join("\n")}`;
    const pdf = latin1(buildResumePdf(long, "Long resume"));
    const pages = Number(/\/Count (\d+)/.exec(pdf)?.[1]);
    expect(pages).toBeGreaterThan(1);
  });

  it("handles empty input without crashing", () => {
    const pdf = latin1(buildResumePdf("", "Empty"));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
  });
});
