/**
 * The page tells the browser it is dark.
 *
 * The site paints itself dark with its own colours, but what the browser draws itself (the open
 * list of a `<select>`, a date field, a scrollbar) follows the page's `color-scheme`, which is
 * light unless the page says otherwise: an open list drew white text on white. One declaration in
 * the first `:root` block of `globals.css` tells the browser, for every page; no other file under
 * `src` declares a scheme, as the CSS property, as `colorScheme` in a page's metadata or as one of
 * Tailwind's `scheme-*` classes. A `prefers-color-scheme` media query is not a declaration.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const GLOBALS = "app/globals.css";

/** Every file under `dir`, as a path relative to `src` with `/` between segments. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return [relative(SRC, full).split(sep).join("/")];
  });
}

/** A colour scheme declared: the CSS property, the metadata key, or one of Tailwind's `scheme-*`
 *  classes. `prefers-color-scheme` reads the visitor's setting and declares nothing. */
const DECLARES_SCHEME =
  /(?<!prefers-)color-scheme|colorScheme|(?<![\w-])scheme-(?:normal|dark|light|light-dark|only-dark|only-light)(?![\w-])/;

describe("the page's colour scheme", () => {
  test("the first :root block of globals.css declares color-scheme: dark", () => {
    const css = readFileSync(join(SRC, GLOBALS), "utf8");
    const firstRoot = /:root\s*\{([^}]*)\}/.exec(css);
    expect(firstRoot).not.toBeNull();
    expect(firstRoot![1]).toMatch(/^\s*color-scheme: dark;\s*$/m);
  });

  const others = filesUnder(SRC).filter((file) => file !== GLOBALS);

  test("the walk reads the site's files", () => {
    expect(others).toContain("app/layout.tsx");
    expect(others).toContain("app/legal-body/page.tsx");
    expect(others.length).toBeGreaterThan(100);
  });

  test("no other file under src declares a colour scheme", () => {
    const declaring = others.filter((file) =>
      DECLARES_SCHEME.test(readFileSync(join(SRC, file), "utf8")),
    );
    expect(declaring).toEqual([]);
  });

  test("the pattern reads a declaration in each of its forms, and not a media query", () => {
    for (const line of [
      "color-scheme: light;",
      'colorScheme: "light"',
      'className="scheme-light"',
      'className="md:scheme-only-dark p-2"',
      "scheme-light-dark",
    ]) {
      expect(DECLARES_SCHEME.test(line)).toBe(true);
    }
    for (const line of [
      "@media (prefers-color-scheme: dark) {",
      'className="colour-scheme-note"',
      'className="scheme-lighter"',
      'className="my-scheme-dark"',
    ]) {
      expect(DECLARES_SCHEME.test(line)).toBe(false);
    }
  });
});
