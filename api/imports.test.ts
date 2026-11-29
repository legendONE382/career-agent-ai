import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Vercel transpiles each function to ESM without bundling, so relative imports
// must carry an explicit extension (e.g. "./core.js") or Node fails at runtime
// with ERR_MODULE_NOT_FOUND.
describe("serverless API module resolution", () => {
  it("uses explicit file extensions for relative imports", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const offenders: string[] = [];

    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const source = readFileSync(join(dir, file), "utf8");
      for (const match of source.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
        if (!/\.(?:js|mjs|cjs|json)$/.test(match[1])) offenders.push(`${file}: ${match[1]}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
