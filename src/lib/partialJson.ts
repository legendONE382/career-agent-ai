/* Read fields out of JSON that is still streaming in, so the UI can show progress early. */

/** Returns the (possibly incomplete) string value of a JSON field, unescaped. */
export function partialString(json: string, field: string): string {
  const marker = `"${field}"`;
  const at = json.indexOf(marker);
  if (at < 0) return "";

  let i = at + marker.length;
  while (i < json.length && json[i] !== ":") i++;
  i++;
  while (i < json.length && /\s/.test(json[i])) i++;
  if (json[i] !== '"') return "";
  i++;

  let out = "";
  while (i < json.length) {
    const ch = json[i];
    if (ch === '"') break;
    if (ch !== "\\") {
      out += ch;
      i++;
      continue;
    }
    const next = json[i + 1];
    if (next === undefined) break;
    if (next === "u") {
      const hex = json.slice(i + 2, i + 6);
      if (hex.length < 4) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 6;
      continue;
    }
    out += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
    i += 2;
  }
  return out;
}

/** Counts how many times a key has appeared — used to count streamed array items. */
export function countKey(json: string, key: string): number {
  const re = new RegExp(`"${key}"\\s*:`, "g");
  return (json.match(re) ?? []).length;
}
