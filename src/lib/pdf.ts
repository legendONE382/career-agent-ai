/**
 * Dependency-free resume → PDF writer.
 *
 * Uses the PDF core fonts (Helvetica/Courier) so the file is tiny, opens everywhere and
 * keeps selectable, ATS-parsable text — unlike canvas/screenshot based HTML→PDF tools.
 */

type FontKey = "regular" | "bold" | "italic" | "boldItalic" | "mono";

const FONT_REF: Record<FontKey, string> = {
  regular: "F1",
  bold: "F2",
  italic: "F3",
  boldItalic: "F4",
  mono: "F5",
};

const BASE_FONT: Record<FontKey, string> = {
  regular: "Helvetica",
  bold: "Helvetica-Bold",
  italic: "Helvetica-Oblique",
  boldItalic: "Helvetica-BoldOblique",
  mono: "Courier",
};

/* ───────────────────────── metrics ───────────────────────── */

// AFM advance widths (1/1000 em) for character codes 32-126.
const W_REG = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];

const W_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611,
  556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389,
  280, 389, 584,
];

// WinAnsiEncoding codes for the typography the AI likes to produce.
const WIN_ANSI: Record<string, number> = {
  "\u2014": 151,
  "\u2013": 150,
  "\u2018": 145,
  "\u2019": 146,
  "\u201C": 147,
  "\u201D": 148,
  "\u2022": 149,
  "\u2026": 133,
  "\u00A0": 32,
  "\u00B7": 183,
  "\u20AC": 128,
  "\u2122": 153,
};

function byteFor(ch: string): number {
  const mapped = WIN_ANSI[ch];
  if (mapped !== undefined) return mapped;
  const code = ch.codePointAt(0) ?? 63;
  if (code < 32) return 32;
  if (code <= 255) return code;
  return 63;
}

function charWidth(ch: string, font: FontKey): number {
  if (font === "mono") return 600;
  const code = byteFor(ch);
  const table = font === "bold" || font === "boldItalic" ? W_BOLD : W_REG;
  return code >= 32 && code <= 126 ? table[code - 32] : 556;
}

function measure(text: string, font: FontKey, size: number, track = 0): number {
  let units = 0;
  let count = 0;
  for (const ch of text) {
    units += charWidth(ch, font);
    count++;
  }
  return (units / 1000) * size + Math.max(0, count - 1) * track;
}

/* ───────────────────────── markdown → blocks ───────────────────────── */

type BlockKind = "h1" | "h2" | "h3" | "p" | "li" | "oli" | "hr";

interface Run {
  text: string;
  font: FontKey;
}

interface Block {
  kind: BlockKind;
  runs: Run[];
  marker?: string;
}

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;

function inlineRuns(raw: string, base: FontKey): Run[] {
  const runs: Run[] = [];
  const push = (text: string, font: FontKey) => {
    if (text) runs.push({ text, font });
  };
  let last = 0;
  for (const m of raw.matchAll(INLINE)) {
    const index = m.index ?? 0;
    push(raw.slice(last, index), base);
    const token = m[0];
    if (token.startsWith("**")) push(token.slice(2, -2), "bold");
    else if (token.startsWith("__")) push(token.slice(2, -2), "bold");
    else if (token.startsWith("`")) push(token.slice(1, -1), "mono");
    else if (token.startsWith("[")) push(/\[([^\]]+)\]/.exec(token)?.[1] ?? token, base);
    else push(token.slice(1, -1), base === "bold" ? "boldItalic" : "italic");
    last = index + token.length;
  }
  push(raw.slice(last), base);
  return runs;
}

function parseMarkdown(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];

  const flush = () => {
    if (!para.length) return;
    const runs: Run[] = [];
    para.forEach((line, i) => {
      if (i) runs.push({ text: " ", font: "regular" });
      runs.push(...inlineRuns(line, "regular"));
    });
    blocks.push({ kind: "p", runs });
    para = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      const kind: BlockKind = level === 1 ? "h1" : level === 2 ? "h2" : "h3";
      blocks.push({ kind, runs: inlineRuns(heading[2], "bold") });
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush();
      blocks.push({ kind: "hr", runs: [] });
      continue;
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      blocks.push({ kind: "li", runs: inlineRuns(bullet[1], "regular") });
      continue;
    }
    const ordered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      flush();
      blocks.push({ kind: "oli", runs: inlineRuns(ordered[2], "regular"), marker: `${ordered[1]}.` });
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

/* ───────────────────────── layout ───────────────────────── */

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 54;
const MARGIN_TOP = 52;
const MARGIN_BOTTOM = 54;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
// Viewers substitute their own font for the non-embedded core fonts, and some Linux
// fallbacks (DejaVu) run ~12% wider than Helvetica metrics. Wrap inside that budget so
// lines never spill past the margin anywhere.
const COLUMN_W = Math.round(CONTENT_W * 0.9);

interface Style {
  size: number;
  leading: number;
  before: number;
  after: number;
  upper?: boolean;
  track?: number;
  indent?: number;
}

const STYLES: Record<Exclude<BlockKind, "hr">, Style> = {
  h1: { size: 19, leading: 23, before: 0, after: 8 },
  h2: { size: 9.5, leading: 12, before: 13, after: 7, upper: true, track: 0.6 },
  h3: { size: 11, leading: 14, before: 8, after: 2 },
  p: { size: 10, leading: 14.2, before: 0, after: 5 },
  li: { size: 10, leading: 14.2, before: 0, after: 2, indent: 13 },
  oli: { size: 10, leading: 14.2, before: 0, after: 2, indent: 15 },
};

interface Word {
  text: string;
  font: FontKey;
  width: number;
  space: boolean;
}

function toWords(runs: Run[], size: number, track: number): Word[] {
  const words: Word[] = [];
  for (const run of runs) {
    for (const part of run.text.split(/(\s+)/)) {
      if (!part) continue;
      const space = /^\s+$/.test(part);
      words.push({ text: space ? " " : part, font: run.font, width: measure(part, run.font, size, track), space });
    }
  }
  return words;
}

function wrap(words: Word[], maxWidth: number, size: number, track: number): Word[][] {
  const lines: Word[][] = [];
  let line: Word[] = [];
  let width = 0;

  const breakWord = (word: Word) => {
    let rest = word.text;
    while (rest) {
      let fit = rest;
      while (fit.length > 1 && measure(fit, word.font, size, track) > maxWidth) fit = fit.slice(0, -1);
      lines.push([{ text: fit, font: word.font, width: measure(fit, word.font, size, track), space: false }]);
      rest = rest.slice(fit.length);
    }
  };

  for (const word of words) {
    if (word.space) {
      if (line.length) {
        line.push(word);
        width += word.width;
      }
      continue;
    }
    if (line.length && width + word.width > maxWidth) {
      while (line.length && line[line.length - 1].space) line.pop();
      lines.push(line);
      line = [];
      width = 0;
    }
    if (!line.length && word.width > maxWidth) {
      breakWord(word);
      continue;
    }
    line.push(word);
    width += word.width;
  }
  while (line.length && line[line.length - 1].space) line.pop();
  if (line.length) lines.push(line);
  return lines;
}

/* ───────────────────────── PDF writing ───────────────────────── */

/** Metadata strings are read with PDFDocEncoding, so keep them plain ASCII. */
function ascii(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2022]/g, "-")
    .replace(/[^\x20-\x7E]/g, "")
    .trim();
}

function pdfString(text: string): string {
  let out = "(";
  for (const ch of text) {
    const code = byteFor(ch);
    if (code === 40 || code === 41 || code === 92) out += `\\${String.fromCharCode(code)}`;
    else if (code < 32 || code > 126) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(code);
  }
  return `${out})`;
}

function textLine(line: Word[], x: number, y: number, size: number, track: number): string {
  const ops = ["BT", `${x.toFixed(2)} ${y.toFixed(2)} Td`];
  if (track > 0) ops.push(`${track} Tc`);
  let font: FontKey | null = null;
  let buffer = "";
  const flush = () => {
    if (!buffer) return;
    ops.push(`${pdfString(buffer)} Tj`);
    buffer = "";
  };
  for (const word of line) {
    if (word.font !== font) {
      flush();
      ops.push(`/${FONT_REF[word.font]} ${size} Tf`);
      font = word.font;
    }
    buffer += word.text;
  }
  flush();
  ops.push("ET");
  return ops.join("\n");
}

function rule(x1: number, y: number, x2: number, weight = 0.8): string {
  return `${weight} w\n${x1} ${y.toFixed(2)} m ${x2} ${y.toFixed(2)} l S`;
}

export function buildResumePdf(markdown: string, title: string): Uint8Array<ArrayBuffer> {
  const blocks = parseMarkdown(markdown);
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE_H - MARGIN_TOP;

  const newPage = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN_TOP;
  };

  const ensure = (needed: number) => {
    if (y - needed < MARGIN_BOTTOM) newPage();
  };

  blocks.forEach((block, index) => {
    if (block.kind === "hr") {
      ensure(14);
      y -= 6;
      ops.push(rule(MARGIN_X, y, MARGIN_X + COLUMN_W, 0.6));
      y -= 8;
      return;
    }

    const style = STYLES[block.kind];
    const indent = style.indent ?? 0;
    const runs = style.upper ? block.runs.map((r) => ({ ...r, text: r.text.toUpperCase() })) : block.runs;
    const track = style.track ?? 0;
    const lines = wrap(toWords(runs, style.size, track), COLUMN_W - indent, style.size, track);
    if (!lines.length) return;

    if (index > 0) y -= style.before;
    ensure(style.leading * lines.length + style.after);

    lines.forEach((line, i) => {
      y -= style.leading;
      const x = MARGIN_X + indent;
      if (i === 0 && block.kind === "li") ops.push(textLine([{ text: "•", font: "regular", width: 0, space: false }], MARGIN_X + 2, y, style.size, 0));
      else if (i === 0 && block.kind === "oli" && block.marker)
        ops.push(textLine([{ text: block.marker, font: "regular", width: 0, space: false }], MARGIN_X, y, style.size, 0));
      ops.push(textLine(line, x, y, style.size, track));
      if (block.kind === "h2" && i === lines.length - 1) {
        ops.push(rule(MARGIN_X, y - 3.5, MARGIN_X + COLUMN_W));
      }
    });

    y -= style.after;
  });

  pages.push(ops.join("\n"));

  /* assemble */
  const objects: string[] = [];
  const pageObject = (i: number) => 9 + i * 2;
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObject(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  (Object.keys(FONT_REF) as FontKey[]).forEach((key, i) => {
    objects[3 + i] = `<< /Type /Font /Subtype /Type1 /BaseFont /${BASE_FONT[key]} /Encoding /WinAnsiEncoding >>`;
  });
  objects[8] = `<< /Title ${pdfString(ascii(title))} /Producer (CareerAgent.ai) /Creator (CareerAgent.ai) >>`;
  pages.forEach((content, i) => {
    const page = pageObject(i);
    objects[page] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R /F5 7 0 R >> >> ` +
      `/Contents ${page + 1} 0 R >>`;
    objects[page + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  const count = objects.length;
  const out: number[] = [];
  const offsets: number[] = [];
  const write = (s: string) => {
    for (const ch of s) {
      const code = ch.charCodeAt(0);
      out.push(code < 128 ? code : byteFor(ch));
    }
  };

  write("%PDF-1.4\n");
  for (let i = 1; i < count; i++) {
    offsets[i] = out.length;
    write(`${i} 0 obj\n${objects[i]}\nendobj\n`);
  }

  const xref = out.length;
  let table = `xref\n0 ${count}\n0000000000 65535 f\r\n`;
  for (let i = 1; i < count; i++) table += `${String(offsets[i]).padStart(10, "0")} 00000 n\r\n`;
  write(table);
  write(`trailer\n<< /Size ${count} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return new Uint8Array(out);
}

/** Ready-to-download PDF blob for the tailored resume. */
export function resumeToPdf(markdown: string, title: string): Blob {
  return new Blob([buildResumePdf(markdown, title)], { type: "application/pdf" });
}
