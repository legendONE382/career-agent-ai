import { describe, expect, it } from "vitest";
import { countKey, partialString } from "./partialJson";

describe("partialString", () => {
  it("reads a complete string field", () => {
    expect(partialString('{"resumeMarkdown":"# Jane Doe\\n## Skills"}', "resumeMarkdown")).toBe("# Jane Doe\n## Skills");
  });

  it("returns what has streamed so far for an unfinished value", () => {
    expect(partialString('{"resumeMarkdown":"# Jane Do', "resumeMarkdown")).toBe("# Jane Do");
  });

  it("decodes escaped quotes, backslashes and unicode", () => {
    expect(partialString('{"t":"say \\"hi\\" \\u2192 done"}', "t")).toBe('say "hi" → done');
  });

  it("does not confuse a field name inside a value", () => {
    const json = '{"resumeMarkdown":"mentions transcript: yes","transcript":"real"}';
    expect(partialString(json, "transcript")).toBe("real");
  });

  it("returns an empty string when the field has not arrived", () => {
    expect(partialString('{"other":"value"}', "transcript")).toBe("");
  });
});

describe("countKey", () => {
  it("counts streamed array entries", () => {
    const json = '{"questions":[{"category":"Behavioral"},{"category":"Technical"}]}';
    expect(countKey(json, "category")).toBe(2);
  });

  it("ignores the key when absent", () => {
    expect(countKey('{"questions":[', "category")).toBe(0);
  });
});
