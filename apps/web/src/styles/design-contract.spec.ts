import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import chroma from "chroma-js";
import { describe, expect, it } from "vitest";

function sourcesIn(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory()
      ? sourcesIn(path)
      : /\.(?:tsx?|css)$/u.test(path)
        ? [path]
        : [];
  });
}

/** Historical themes cannot satisfy a required token in a real route. */
function activeStyles() {
  const visited = new Set<string>();
  const styles = new Map<string, string>();
  const inlineProperties = new Set<string>();
  const visit = (path: string) => {
    if (visited.has(path)) return;
    visited.add(path);
    const source = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    if (path.endsWith(".css")) styles.set(path, source);
    // Only count inline style declarations in components reachable from a route.
    if (path.endsWith(".tsx")) {
      for (const [, name] of source.matchAll(/["'](--[\w-]+)["']\s*:/gu)) {
        if (name) inlineProperties.add(name);
      }
    }
    const imports = path.endsWith(".css")
      ? [...source.matchAll(/@import\s+["']([^"']+)["']/gu)]
      : [
          ...source.matchAll(
            /\b(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/gu,
          ),
        ];
    for (const match of imports) {
      const specifier = match[1];
      if (!specifier?.startsWith(".")) continue;
      const base = resolve(dirname(path), specifier);
      const target = [
        base,
        `${base}.tsx`,
        `${base}.ts`,
        resolve(base, "index.tsx"),
        resolve(base, "index.ts"),
      ].find(
        (candidate) =>
          existsSync(candidate) && /\.(?:tsx?|css)$/u.test(candidate),
      );
      if (target) visit(target);
    }
  };
  for (const route of sourcesIn(resolve(process.cwd(), "src/app")).filter(
    (path) => path.endsWith(".tsx"),
  ))
    visit(route);
  return { styles, inlineProperties };
}

describe("active design token contract", () => {
  it("keeps workspace surfaces ordered and pairs the sky action and lilac reference with readable ink", () => {
    const { styles } = activeStyles();
    const theme = styles.get(resolve(process.cwd(), "src/styles/design-system.css")) ?? "";
    const colors = Object.fromEntries([...theme.matchAll(/(--[\w-]+):\s*(#[\da-f]{6});/giu)].map(([, name, value]) => [name, value]));
    const surfaces = [0, 1, 2, 3].map((n) => colors[`--surface-${n}`]);
    expect(surfaces).toEqual(["#e9ebee", "#f1f2f4", "#faf9f9", "#ffffff"]);
    const levels = surfaces.map((hex: string) => chroma(hex).luminance());
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThan(levels[i - 1] ?? 0);
    expect(colors["--color-primary-fill"]).toBe("#9dd2ff");
    expect(colors["--color-welcome-lavender"]).toBe("#e8defa");
    for (const fill of ["--color-primary-fill", "--color-primary-fill-hover", "--color-primary-fill-active"])
      expect(chroma.contrast(colors[fill], colors["--color-on-primary-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(chroma.contrast(colors["--assistant-reference-surface"], colors["--assistant-reference-ink"])).toBeGreaterThanOrEqual(4.5);
    for (const [path, source] of styles) {
      // The public lookbook has its own original black-and-white palette.
      if (/\/src\/prototypes\/|\/(?:public-landing|runway-gallery)\.module\.css$/u.test(path.replaceAll("\\", "/"))) continue;
      expect(source, path).not.toMatch(/(?:#000(?:000)?\b|rgba?\(\s*0\s*[, ]\s*0\s*[, ]\s*0\s*[,/)]|:\s*black\s*[;}])/iu);
    }
  });
  it("resolves required tokens from styles actually imported by a route", () => {
    const { styles, inlineProperties } = activeStyles();
    expect(
      styles.has(resolve(process.cwd(), "src/styles/design-system.css")),
    ).toBe(true);
    expect(
      styles.has(resolve(process.cwd(), "src/styles/design-tokens.css")),
    ).toBe(false);
    const defined = new Set([
      ...inlineProperties,
      ...[...styles.values()].flatMap((text) =>
        [...text.matchAll(/(--[\w-]+)\s*:/gu)].map((match) => match[1]),
      ),
    ]);
    const missing = [...styles].flatMap(([path, text]) =>
      [...text.matchAll(/var\(\s*(--[\w-]+)\s*\)/gu)]
        .filter((match) => !defined.has(match[1]))
        .map((match) => `${path}: ${match[1]}`),
    );
    expect([...new Set(missing)]).toEqual([]);
  });
});
