/**
 * THE STORED TEXT OF A SCHEMA OBJECT, NORMALISED, so that two texts of the same definition compare
 * equal. Its own module, with no import of its own, so that `db.ts` and `tableRebuild.ts` both
 * read it without importing each other. `db.ts` exports it too, for the modules and tests that
 * import it from there.
 */

const PLAIN_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const IDENTIFIER_CHARACTER = /[A-Za-z0-9_]/;
const WHITESPACE = /\s/;
/** A bracket or a comma: SQL never needs whitespace beside one to read it. */
const SPACING_FREE_PUNCTUATION = /[(),]/;

/**
 * The stored text of a table or an index, without what may differ between two texts of the same
 * definition:
 *  - whitespace beside a bracket or a comma goes: `a , b` reads `a,b`, and `( x )` reads `(x)`;
 *  - every other run of whitespace becomes one space, and the ends are trimmed;
 *  - identifier quoting is removed, whichever of the three styles it uses (`"name"`, `[name]` or
 *    backticks). A name that is only a name inside its quotes keeps them, as `"name"`.
 *
 * SQLite itself rewrites a table's stored text when the table is renamed: it puts the name in
 * double quotes. So a table rebuilt from the same definition does not read back byte for byte.
 * And it lays out a column added by `ALTER TABLE ... ADD COLUMN` its own way: on a table with no
 * table constraint, the column goes just before the closing bracket, after the line break that
 * preceded it (`CURRENT_TIMESTAMP\n  , note TEXT)`), where a DDL declares it after the comma
 * (`CURRENT_TIMESTAMP,\n    note TEXT\n  )`). With the whitespace beside brackets and commas gone,
 * the two read the same.
 *
 * A string and a comment are copied exactly as written. A string is data: `'a  b'` and `'a b'` are
 * two values, and so are `'a , b'` and `'a, b'`; a bracket or a quote inside one (`GLOB '*[^0-9]*'`)
 * is not identifier quoting. A comment may hold a quote of its own, which must not be read as the
 * start of a string.
 */
export function normalizeSchemaSql(sql: string): string {
  let out = "";
  let i = 0;
  /** Copies `sql[i..end)` exactly, and moves past it. */
  const copyTo = (end: number) => {
    out += sql.slice(i, end);
    i = end;
  };
  while (i < sql.length) {
    const c = sql.charAt(i);
    if (c === "'") {
      // A string, to its closing quote; a doubled quote inside it is one quote of the text.
      let j = i + 1;
      while (j < sql.length && (sql.charAt(j) !== "'" || sql.charAt(j + 1) === "'"))
        j += sql.charAt(j) === "'" ? 2 : 1;
      copyTo(Math.min(j + 1, sql.length));
    } else if (c === "-" && sql.charAt(i + 1) === "-") {
      // A line comment, with the line end that closes it. That line end is the only whitespace
      // that must stay, so the run after it is dropped.
      const lineEnd = sql.indexOf("\n", i);
      copyTo(lineEnd === -1 ? sql.length : lineEnd + 1);
      while (i < sql.length && WHITESPACE.test(sql.charAt(i))) i += 1;
    } else if (c === "/" && sql.charAt(i + 1) === "*") {
      const close = sql.indexOf("*/", i + 2);
      copyTo(close === -1 ? sql.length : close + 2);
    } else if (c === '"' || c === "`" || c === "[") {
      // A quoted identifier, to its closing quote; `"` and the backtick are doubled to stand for
      // themselves inside the name.
      const close = c === "[" ? "]" : c;
      let name = "";
      let j = i + 1;
      while (j < sql.length) {
        const d = sql.charAt(j);
        if (d === close) {
          if (close === "]" || sql.charAt(j + 1) !== close) break;
          j += 1;
        }
        name += d;
        j += 1;
      }
      const after = sql.charAt(j + 1);
      if (PLAIN_IDENTIFIER.test(name)) {
        // The bare name, kept apart from a word it touched only through its quotes.
        const before = out.slice(-1);
        out += `${IDENTIFIER_CHARACTER.test(before) ? " " : ""}${name}${IDENTIFIER_CHARACTER.test(after) ? " " : ""}`;
      } else out += `"${name.replaceAll('"', '""')}"`;
      i = Math.min(j + 1, sql.length);
    } else if (WHITESPACE.test(c)) {
      while (i < sql.length && WHITESPACE.test(sql.charAt(i))) i += 1;
      // Beside a bracket or a comma the run goes entirely. The next character is read where the
      // scan stands, outside any string, comment or quoted name. So was the last one written when
      // it is a bracket or a comma: a string ends with its quote, a comment with `*/` or a line
      // end, and a quoted name with a quote or a name character.
      const besidePunctuation =
        SPACING_FREE_PUNCTUATION.test(out.slice(-1)) ||
        SPACING_FREE_PUNCTUATION.test(sql.charAt(i));
      if (!besidePunctuation) out += " ";
    } else {
      out += c;
      i += 1;
    }
  }
  return out.trim();
}
