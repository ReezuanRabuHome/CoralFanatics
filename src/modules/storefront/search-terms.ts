/** Search words and LIKE escaping. Pure, so the shop's search box and the tests can share them. */

const MAX_WORDS = 8;
const MAX_WORD = 40;

/** Control characters (NUL included, which Postgres refuses in text) are dropped from each word. */
const CONTROL = /[\u0000-\u001F\u007F]/g;

/** The words of a search: lower case, at most 8 of them, each at most 40 characters, with control characters removed. */
export function searchTerms(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(CONTROL, ""))
    .filter(Boolean)
    .slice(0, MAX_WORDS)
    .map((w) => w.slice(0, MAX_WORD));
}

/** Makes `\`, `%` and `_` plain characters inside a LIKE pattern (use with ESCAPE '\'). */
export const escapeLike = (term: string) => term.replace(/[\\%_]/g, (c) => `\\${c}`);
