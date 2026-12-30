/**
 * The runbook of the guardian accounts (back/docs/runbooks/guardian-accounts.md) names every ops
 * line of the founders' code, and each one that pages in the table an operator reads first: a line
 * added to the code and not to the page fails here, and so does one the page keeps after the code
 * dropped it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

/** This file is back/backend/test/docs. */
const BACKEND = join(import.meta.dirname, "..", "..");
const read = (...path: string[]) => readFileSync(join(BACKEND, ...path), "utf8");

const sources = ["founder", "guardianAccount"].flatMap((dir) =>
  readdirSync(join(BACKEND, "src", dir)).map((file) => read("src", dir, file)),
);
sources.push(read("src", "api", "routes", "founder.ts"));
const code = sources.join("\n");
const all = (text: string, pattern: RegExp): string[] => [
  ...new Set([...text.matchAll(pattern)].map(([, name]) => name as string)),
];

/** Those written by name, with what they say up to the statement's end. */
const written = [...code.matchAll(/opsLog\(\s*"([a-z_]+)"([^;]*);/g)];
/** Those chosen before they are written: what a send in trouble is told as, and the gate's two. */
const chosen = all(code, /(?:event|offEvent|onEvent): "([a-z_]+)"/g);
const events = [...new Set([...written.map(([, name]) => name as string), ...chosen])];
const critical = [
  ...new Set(
    written.filter(([, , fields]) => fields?.includes('"CRITICAL"')).map(([, name]) => name),
  ),
  ...chosen.filter((name) => !name.startsWith("guardian_account_gate_")),
];

const page = read("..", "docs", "runbooks", "guardian-accounts.md");
/** The lines the tables of a part of the page name, each row's first cell. */
const rowsOf = (text: string): string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .flatMap((line) => all(line.split(" | ")[0] as string, /`([a-z]+(?:_[a-z]+)+)`/g));
const paging = page.slice(page.indexOf("## 4."), page.indexOf("**The lines that do not page**"));

test("the only line written under a name that is not in its own statement is one read above", () => {
  expect(all(code, /opsLog\(\s*([^"\s,]+)/g)).toEqual(["line.event"]);
  expect(chosen).toHaveLength(4);
});

test("every line the founders' code writes is in the page, and the page names no other", () => {
  expect([...new Set(rowsOf(page))].sort()).toEqual([...events].sort());
});

test("every line that pages is in the table of those that do, and no other is", () => {
  expect(critical.length).toBeGreaterThan(10);
  expect(rowsOf(paging).sort()).toEqual([...critical].sort());
});
