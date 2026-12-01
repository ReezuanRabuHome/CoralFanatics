import { describe, expect, test } from "vitest";
import { CsvError, parseCsv, parseCsvRows } from "@/modules/catalog/csv";

/** Review Focus 1: a CSV saved by Excel (BOM, quoted commas, doubled quotes, CRLF, a trailing empty line) parses exactly. */
describe("parseCsv", () => {
  test("plain rows", () => {
    expect(parseCsv("a,b,c\n1,2,3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  test("a byte order mark is removed", () => {
    expect(parseCsv("﻿category path,name\nx,y")).toEqual([
      ["category path", "name"],
      ["x", "y"],
    ]);
  });

  test("CRLF and LF line ends both work, even mixed", () => {
    expect(parseCsv("a,b\r\n1,2\n3,4\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  test("a quoted field keeps its commas", () => {
    expect(parseCsv('name,description\nPump,"Quiet, small, strong"')).toEqual([
      ["name", "description"],
      ["Pump", "Quiet, small, strong"],
    ]);
  });

  test("doubled quotes inside a quoted field are one quote", () => {
    expect(parseCsv('a\n"The ""Nano"" pump"\n""""')).toEqual([["a"], ['The "Nano" pump'], ['"']]);
  });

  test("line breaks inside quotes stay in the field (CRLF inside is kept as typed)", () => {
    expect(parseCsv('a,b\n"line one\nline two",x\r\n"crlf\r\ninside",y')).toEqual([
      ["a", "b"],
      ["line one\nline two", "x"],
      ["crlf\r\ninside", "y"],
    ]);
  });

  test("one trailing empty line is ignored; an empty field at the end of a row is kept", () => {
    expect(parseCsv("a,b\r\n1,\r\n")).toEqual([
      ["a", "b"],
      ["1", ""],
    ]);
    expect(parseCsv("a,b\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  test("empty fields and an empty quoted field", () => {
    expect(parseCsv(',"",x\n')).toEqual([["", "", "x"]]);
  });

  test("a lone CR (old Mac line ends) ends a row too, and counts as a line inside quotes", () => {
    expect(parseCsv("a,b\r1,2\r3,4\r")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(parseCsv('a\r"x\ry"')).toEqual([["a"], ["x\ry"]]);
    expect(parseCsvRows('a\r"two\rlines"\rlast').map((r) => r.line)).toEqual([1, 2, 4]);
  });

  test("Excel's sep=, first line is skipped", () => {
    expect(parseCsv("sep=,\r\na,b\r\n1,2\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv("﻿sep=,\na\n")).toEqual([["a"]]);
  });

  test("an unterminated quote is an error naming the line it opened on", () => {
    expect(() => parseCsv('a,b\n1,2\n3,"open\nstill open')).toThrow(CsvError);
    try {
      parseCsv('a,b\n1,2\n3,"open\nstill open');
    } catch (e) {
      expect((e as CsvError).line).toBe(3);
      expect((e as Error).message).toBe("Line 3: a quote is opened and never closed. Check that line in the file.");
    }
  });

  test("a quote in the middle of an unquoted field is kept as text", () => {
    expect(parseCsv('a\n12" pipe')).toEqual([["a"], ['12" pipe']]);
  });

  test("text after a closing quote is kept, like Excel does", () => {
    expect(parseCsv('a\n"quoted"tail')).toEqual([["a"], ["quotedtail"]]);
  });

  test("an empty file has no rows", () => {
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("﻿")).toEqual([]);
    expect(parseCsv("\r\n")).toEqual([]);
  });

  test("blank lines in the middle are rows with one empty field", () => {
    expect(parseCsv("a\n\nb")).toEqual([["a"], [""], ["b"]]);
  });

  test("the full Excel file: BOM, CRLF, quoted commas, doubled quotes, a newline in quotes and the final line end", () => {
    const text =
      "﻿category path,name,brand,size,sku,price,compare at,stock,low stock at,description,livestock\r\n" +
      'Equipment › Pumps,"Return pump, DC",Sample Brand,3000 L/h,,185.00,,2,1,"Quiet, with ""eco"" mode\r\nand a controller",no\r\n' +
      "Additives > Balling,Two-part,Sample Brand,,TP-1,39,45,7,3,,no\r\n";
    expect(parseCsv(text)).toEqual([
      ["category path", "name", "brand", "size", "sku", "price", "compare at", "stock", "low stock at", "description", "livestock"],
      ["Equipment › Pumps", "Return pump, DC", "Sample Brand", "3000 L/h", "", "185.00", "", "2", "1", 'Quiet, with "eco" mode\r\nand a controller', "no"],
      ["Additives > Balling", "Two-part", "Sample Brand", "", "TP-1", "39", "45", "7", "3", "", "no"],
    ]);
  });
});

describe("parseCsvRows", () => {
  test("each row carries the file line it starts on, counting the skipped sep line and newlines inside quotes", () => {
    const rows = parseCsvRows('sep=,\na,b\n"two\nlines",x\nlast,y\n');
    expect(rows.map((r) => r.line)).toEqual([2, 3, 5]);
    expect(rows.map((r) => r.cells)).toEqual([
      ["a", "b"],
      ["two\nlines", "x"],
      ["last", "y"],
    ]);
  });
});
