"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Pill } from "@/components/StatusBadge";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { useHydrated } from "@/lib/use-hydrated";
import { commitImportAction, previewImportAction } from "@/modules/catalog/actions";
import type { ImportPreview, ImportRow } from "@/modules/catalog/import";

/** Kept in step with MAX_BYTES on the server, so a big file is refused here before it is sent (the server checks again). */
const MAX_BYTES = 1_000_000;
const TOO_BIG = "The file is larger than 1 MB. Split it into smaller files.";

const n = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-SG")} ${count === 1 ? one : many}`;

/** "12 new products with 30 sizes; 2 rows have errors" */
function summaryText(s: ImportPreview["summary"]): string {
  const made = `${n(s.products, "new product")} with ${n(s.sizes, "size")}`;
  return s.errors ? `${made}; ${n(s.errors, "row")} ${s.errors === 1 ? "has" : "have"} errors` : made;
}

function Details({ row: r }: { row: ImportRow }) {
  if (r.outcome === "error") return <span className="text-fg">{r.message}</span>;
  return (
    <span className="text-fg-2">
      <span className="text-fg">{r.sku}</span> · {formatPrice(r.priceCents ?? 0)} · {r.stock} in stock{r.outlet ? ` at ${r.outlet}` : ""}
    </span>
  );
}

function Outcome({ row }: { row: ImportRow }) {
  if (row.outcome === "error") return <Pill tone="danger">Error</Pill>;
  return <Pill tone={row.outcome === "new product" ? "success" : "neutral"}>{row.outcome === "new product" ? "New product" : "New size"}</Pill>;
}

/**
 * Choose a CSV file: the server checks every row and the preview lists what each would become. Nothing is written
 * until Import is pressed, and Import stays off while any row has an error.
 * The file's bytes are read once, when it is chosen, and the picker is cleared: choosing the same file again (fixed in
 * Excel) always checks it afresh, and Import sends exactly the bytes that were checked, never a newer copy from disk.
 * The server checks them all over again before writing.
 */
export function ImportForm() {
  const ready = useHydrated();
  const input = useRef<HTMLInputElement>(null);
  /** The bytes that were checked, as a file of their own (so a later edit on disk can't change what is imported). */
  const [file, setFile] = useState<File>();
  /** Only the latest choice's answer counts, if a slow check for an earlier choice comes back after it. */
  const latest = useRef(0);
  const [preview, setPreview] = useState<ImportPreview>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"checking" | "importing">();
  const [done, setDone] = useState<{ products: number; sizes: number }>();
  const [onlyErrors, setOnlyErrors] = useState(false);

  const form = (f: File) => {
    const fd = new FormData();
    fd.set("file", f);
    return fd;
  };

  async function check(chosen: File | undefined) {
    const turn = ++latest.current;
    setFile(undefined);
    setPreview(undefined);
    setError(undefined);
    setDone(undefined);
    setOnlyErrors(false);
    if (!chosen) return;
    if (chosen.size > MAX_BYTES) {
      // Cleared here too, so choosing the trimmed file again under the same name fires a change and checks it.
      if (input.current) input.current.value = "";
      return setError(TOO_BIG);
    }
    setBusy("checking");
    try {
      let snapshot: File;
      try {
        snapshot = new File([await chosen.arrayBuffer()], chosen.name, { type: chosen.type || "text/csv" });
      } catch {
        return setError("That file couldn't be read. Choose it again.");
      } finally {
        // Cleared once read, so choosing the same file again (after fixing it) starts a fresh check.
        if (input.current) input.current.value = "";
      }
      const r = await previewImportAction(form(snapshot));
      if (turn !== latest.current) return;
      if (!r.ok) return setError(r.error);
      setFile(snapshot);
      setPreview({ rows: r.rows, ready: r.ready, summary: r.summary });
    } catch {
      if (turn === latest.current) setError(ACTION_FAILED);
    } finally {
      if (turn === latest.current) setBusy(undefined);
    }
  }

  async function commit() {
    if (!file) return;
    setError(undefined);
    setBusy("importing");
    try {
      const r = await commitImportAction(form(file));
      if (!r.ok) return setError(r.error);
      setDone({ products: r.products, sizes: r.sizes });
      setPreview(undefined);
      setFile(undefined);
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(undefined);
    }
  }

  const rows = preview ? (onlyErrors ? preview.rows.filter((r) => r.outcome === "error") : preview.rows) : [];

  return (
    <div data-hydrates="" data-ready={ready ? "true" : undefined} className="mt-5 space-y-4">
      <Card className="p-5">
        <Label htmlFor="import-file">CSV file</Label>
        <input
          ref={input}
          id="import-file"
          type="file"
          accept=".csv,text/csv"
          disabled={!!busy}
          onChange={(e) => check(e.currentTarget.files?.[0])}
          className="mt-1 block min-h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 py-2 text-fg file:mr-3 file:h-9 file:rounded-[4px] file:border-0 file:bg-surface-3 file:px-3 file:font-semibold file:text-fg"
        />
        <p className="mt-2 text-[14px] text-fg-2">
          Choosing a file checks it. Nothing is saved until you press Import. After fixing the file, choose it again.
        </p>
      </Card>

      <div aria-live="polite" className="space-y-3">
        {busy === "checking" && <Alert tone="info">Checking the file…</Alert>}
        {busy === "importing" && <Alert tone="info">Importing… this can take a minute for a large file.</Alert>}
        {error && <Alert>{error}</Alert>}
        {done && (
          <Alert tone="success">
            Imported {n(done.products, "product")} with {n(done.sizes, "size")} as drafts.{" "}
            <Link href="/admin/products?status=DRAFT" className="font-semibold underline">
              See the drafts
            </Link>
          </Alert>
        )}
      </div>

      {preview && (
        <Card aria-labelledby="import-preview" className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div>
              <p className="text-[14px] text-fg-2" data-import-file>
                Checked: <span className="break-all text-fg">{file?.name}</span>
              </p>
              <h2 id="import-preview" className="mt-0.5 text-[17px] font-semibold">
                {summaryText(preview.summary)}
              </h2>
              <p className="mt-0.5 text-[14px] text-fg-2">
                {preview.ready
                  ? "Check the rows, then press Import. Every product is saved as a draft."
                  : "Fix the rows with errors in the file, then choose it again. Nothing has been imported."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {preview.summary.errors > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  className={cn("h-11", onlyErrors && "border-glow bg-surface-3")}
                  aria-pressed={onlyErrors}
                  onClick={() => setOnlyErrors((v) => !v)}
                >
                  Only rows with errors
                </Button>
              )}
              <Button type="button" className="h-11" disabled={!preview.ready || !!busy} onClick={commit}>
                Import
              </Button>
            </div>
          </div>
          {/* Phones: one card per row, so the reason has the full width. */}
          <ul className="divide-y divide-line text-[14px] sm:hidden" aria-label="What each row of the file would become">
            {rows.map((r) => (
              <li key={r.line} data-import-card={r.line} className="space-y-1.5 px-5 py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-fg-2">Line {r.line}</span>
                  <Outcome row={r} />
                </div>
                <p className="break-words">
                  {r.product ?? "—"} <span className="text-fg-2">· {r.size}</span>
                </p>
                <p>
                  <Details row={r} />
                </p>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-left text-[14px]">
              <caption className="sr-only">What each row of the file would become</caption>
              <thead className="text-xs text-fg-2">
                <tr className="border-b border-line">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Line
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Outcome
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Product and size
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.line} data-import-line={r.line} className="align-top">
                    <td className="px-4 py-2.5 tabular text-fg-2">{r.line}</td>
                    <td className="px-4 py-2.5">
                      <Outcome row={r} />
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="break-words">{r.product ?? "—"}</div>
                      <div className="text-fg-2">{r.size}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <Details row={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
