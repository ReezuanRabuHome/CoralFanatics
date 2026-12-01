/**
 * A small CSV reader (RFC 4180) for files saved by Excel, with no dependency:
 * - a byte order mark at the start is removed;
 * - rows end with CRLF, LF or a lone CR (old Mac files; mixed is fine); the line end after the last row is optional, and one empty line after it is ignored;
 * - a field in double quotes can hold commas, line breaks and doubled quotes ("" is one quote);
 * - Excel's "sep=," first line is skipped;
 * - a quote that is opened and never closed is an error naming the line it opened on.
 * A quote inside an unquoted field is kept as text, and text after a closing quote is kept too (as Excel reads it).
 */

export class CsvError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
  }
}

/** One row with the file line it starts on (1-based), so messages can point at the line the owner sees. */
export type CsvRow = { line: number; cells: string[] };

export function parseCsvRows(input: string): CsvRow[] {
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  let line = 1;
  const sep = /^sep=,(\r\n|\n|\r|$)/.exec(text);
  if (sep) {
    text = text.slice(sep[0].length);
    line = 2;
  }
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let field = "";
  let rowLine = line;
  let i = 0;
  let quoted = false;
  let quoteLine = 0;
  const endRow = () => {
    cells.push(field);
    rows.push({ line: rowLine, cells });
    cells = [];
    field = "";
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          quoted = false;
          i++;
        }
        continue;
      }
      // A line break inside quotes stays in the field; it still moves the line count on (CRLF counts once).
      if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line++;
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      quoteLine = line;
      i++;
    } else if (ch === ",") {
      cells.push(field);
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      endRow();
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      line++;
      rowLine = line;
    } else {
      field += ch;
      i++;
    }
  }
  if (quoted) throw new CsvError(`Line ${quoteLine}: a quote is opened and never closed. Check that line in the file.`, quoteLine);
  // Anything after the last line end is the last row; a file that ends with a line end has nothing more.
  if (field !== "" || cells.length) endRow();
  // One empty line at the very end (a blank line after the last row) is ignored.
  const last = rows.at(-1);
  if (last && last.cells.length === 1 && last.cells[0] === "") rows.pop();
  return rows;
}

export const parseCsv = (text: string): string[][] => parseCsvRows(text).map((r) => r.cells);
