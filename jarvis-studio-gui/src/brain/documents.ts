/* Office documents (DOCX/XLSX) read on the phone: both are ZIP archives of XML, so a
 * small reader here turns them into the same plain text a .txt attachment gives the
 * model — summarise, search and Q&A then work exactly as they do for text files, on
 * any provider, with no new dependency and nothing uploaded anywhere.
 *
 * Only the XML parts that hold words are opened, each size-capped before it is
 * inflated, so a crafted archive can't expand without bound (zip bomb). Formatting,
 * images, macros and embedded objects are never read or run. */

export type OfficeKind = "docx" | "xlsx";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Which Office document this is, by extension first (Android often reports
 *  octet-stream), then MIME. A hostile name (newline/NUL, double extension) is none. */
export function officeKind(name: string, type = ""): OfficeKind | null {
  if (/[\u0000-\u001f]/.test(name)) return null;
  if (/\.docx$/i.test(name) || type === DOCX_MIME) return "docx";
  if (/\.xlsx$/i.test(name) || type === XLSX_MIME) return "xlsx";
  return null;
}

/** One XML part, inflated: real documents' parts are far under this. */
const PART_CAP = 20 * 1024 * 1024;
/** All parts opened for one document, inflated. */
const TOTAL_CAP = 40 * 1024 * 1024;
const ENTRY_CAP = 2_000;

interface ZipEntry {
  name: string;
  method: number;
  compressed: number;
  inflated: number;
  localAt: number;
}

function zipEntries(view: DataView, bytes: Uint8Array): Map<string, ZipEntry> {
  // End of central directory: last record, after an optional comment (≤64 KB).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_536); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a ZIP archive");
  const count = view.getUint16(eocd + 10, true);
  if (count > ENTRY_CAP) throw new Error("archive has too many entries");
  let at = view.getUint32(eocd + 16, true);
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50)
      throw new Error("archive directory is damaged");
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    entries.set(name, {
      name,
      method: view.getUint16(at + 10, true),
      compressed: view.getUint32(at + 20, true),
      inflated: view.getUint32(at + 24, true),
      localAt: view.getUint32(at + 42, true),
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflate(data: Uint8Array, cap: number): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new Error("document part is too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

class OfficeArchive {
  private spent = 0;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly entries: Map<string, ZipEntry>,
  ) {}

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  /** One XML part as text, or null when the archive doesn't hold it. */
  async xml(name: string): Promise<string | null> {
    const entry = this.entries.get(name);
    if (!entry) return null;
    if (entry.inflated > PART_CAP || this.spent + entry.inflated > TOTAL_CAP)
      throw new Error("document is too large to read here");
    this.spent += entry.inflated;
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    const at = entry.localAt;
    if (at + 30 > this.bytes.length || view.getUint32(at, true) !== 0x04034b50)
      throw new Error("archive entry is damaged");
    const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    const data = this.bytes.subarray(start, start + entry.compressed);
    if (data.length !== entry.compressed) throw new Error("archive entry is truncated");
    const raw =
      entry.method === 0
        ? data
        : entry.method === 8
          ? await inflate(data, PART_CAP)
          : (() => {
              throw new Error("unsupported compression in document");
            })();
    return new TextDecoder().decode(raw);
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function xmlText(xml: string): string {
  return xml
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
      if (body.startsWith("#x")) return String.fromCodePoint(parseInt(body.slice(2), 16));
      if (body.startsWith("#")) return String.fromCodePoint(parseInt(body.slice(1), 10));
      return ENTITIES[body] ?? whole;
    });
}

const attr = (tag: string, name: string): string =>
  xmlText(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "");

/** The words inside every <…:t> run of an XML fragment, in order. */
function runs(xml: string): string {
  let out = "";
  const re = /<(?:\w+:)?(t|tab|br|cr)(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?\1>)/g;
  for (const m of xml.matchAll(re)) {
    if (m[1] === "t") out += xmlText(m[2] ?? "");
    else out += m[1] === "tab" ? "\t" : "\n";
  }
  return out;
}

async function docxText(archive: OfficeArchive): Promise<string> {
  const main = await archive.xml("word/document.xml");
  if (main === null) throw new Error("no document body found");
  const parts = [main];
  // Footnotes/endnotes hold real words too; headers/footers are usually page furniture.
  for (const extra of ["word/footnotes.xml", "word/endnotes.xml"]) {
    const xml = await archive.xml(extra);
    if (xml) parts.push(xml);
  }
  const lines: string[] = [];
  for (const xml of parts) {
    for (const para of xml.matchAll(/<(?:\w+:)?p(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?p>/g)) {
      // Table cells are paragraphs too; keep each on its own line rather than merging.
      lines.push(runs(para[1] ?? ""));
    }
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) =>
    runs(m[1] ?? ""),
  );
}

const columnOf = (ref: string): number => {
  let col = 0;
  for (const ch of ref) {
    if (ch < "A" || ch > "Z") break;
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return col - 1;
};

function sheetText(xml: string, shared: string[]): string {
  const lines: string[] = [];
  for (const row of xml.matchAll(/<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const cells: string[] = [];
    for (const cell of (row[1] ?? "").matchAll(
      /<(?:\w+:)?c(\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?c>|<(?:\w+:)?c(\s[^>]*)?\/>/g,
    )) {
      const attrs = cell[1] ?? cell[3] ?? "";
      const body = cell[2] ?? "";
      const type = attr(attrs, "t");
      const value = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1];
      let text = "";
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = runs(body);
      else if (type === "b") text = value === "1" ? "TRUE" : "FALSE";
      else if (value !== undefined) text = xmlText(value); // number, cached formula result, error
      const col = columnOf(attr(attrs, "r"));
      if (col >= 0) while (cells.length < col) cells.push("");
      cells.push(text.replace(/[\t\r\n]+/g, " "));
    }
    if (cells.some((c) => c !== "")) lines.push(cells.join("\t").replace(/\t+$/, ""));
  }
  return lines.join("\n");
}

async function xlsxText(archive: OfficeArchive): Promise<string> {
  const workbook = await archive.xml("xl/workbook.xml");
  if (workbook === null) throw new Error("no workbook found");
  const rels = (await archive.xml("xl/_rels/workbook.xml.rels")) ?? "";
  const targetById = new Map<string, string>();
  for (const rel of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(rel[0], "Id");
    let target = attr(rel[0], "Target").replace(/^\//, "");
    if (target && !target.startsWith("xl/")) target = `xl/${target}`;
    if (id && target) targetById.set(id, target);
  }
  const shared = sharedStrings(await archive.xml("xl/sharedStrings.xml"));
  const sheets: string[] = [];
  let fallback = 1;
  for (const sheet of workbook.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const name = attr(sheet[0], "name") || `Sheet${fallback}`;
    const path = targetById.get(attr(sheet[0], "r:id")) ?? `xl/worksheets/sheet${fallback}.xml`;
    fallback++;
    const xml = await archive.xml(path);
    if (xml === null) continue;
    const body = sheetText(xml, shared);
    sheets.push(`## ${name}\n${body}`.trimEnd());
  }
  if (!sheets.length) throw new Error("no sheets found");
  return sheets.join("\n\n").trim();
}

/** A DOCX/XLSX file's words as plain text. Throws with a plain reason when the file
 *  isn't a readable Office document; never returns binary rubbish as if it were text. */
export async function officeText(name: string, data: ArrayBuffer): Promise<string> {
  const kind = officeKind(name);
  if (!kind) throw new Error("not a DOCX or XLSX document");
  const bytes = new Uint8Array(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const archive = new OfficeArchive(bytes, zipEntries(view, bytes));
  const text = kind === "docx" ? await docxText(archive) : await xlsxText(archive);
  if (!text) throw new Error("document holds no readable text");
  return text;
}
