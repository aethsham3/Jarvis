/* A file the user attached for JARVIS to read: a PDF (sent to Gemini as the document
 * itself), plain text, or a DOCX/XLSX document (both read on the phone, any model). Its contents are someone's data,
 * never the user's request: index.ts puts them in their own labelled note, so they can't
 * become the objective, pick tools, or count as the user's words in history.
 * Which files can be read and the note are Rust: `core/src/content/attachments.rs`.
 * `textFile` stays here: it holds the whole file as read, which may be far past the cap. */

import { coreCall } from "./core";
import { officeKind, officeText } from "./documents";

export interface AttachedFile {
  name: string;
  /** screen: the words of the app JARVIS was opened over (assistScreen.ts), named by it. */
  kind: "pdf" | "text" | "screen";
  /** pdf: the file, base64. */
  data?: string;
  /** text: what was read, up to TEXT_CAP characters. */
  text?: string;
  truncated?: boolean;
}

/** About 5,000 tokens: enough for notes and short documents, small enough for free tiers. */
export const TEXT_CAP = 20_000;
/** Gemini takes inline documents up to 20 MB per request; base64 adds a third. */
export const PDF_CAP = 10 * 1024 * 1024;
/** DOCX/XLSX, as a file: the parser caps what it inflates well past this. */
export const DOCUMENT_CAP = 10 * 1024 * 1024;

/** By extension first: Android often reports .md and .csv as application/octet-stream. */
export function fileKind(name: string, type = ""): "image" | "pdf" | "text" | "document" | null {
  // Office documents are decided here as well as in the core, so a core built before
  // they were readable still lets them through to the phone-side parser.
  if (officeKind(name, type)) return "document";
  return coreCall("content.file_kind", name, type);
}

/** A DOCX/XLSX attachment as the text file the rest of the turn already understands. */
export async function documentFile(name: string, data: ArrayBuffer): Promise<AttachedFile> {
  return textFile(name, await officeText(name, data));
}

export function textFile(name: string, raw: string): AttachedFile {
  const text = raw.replace(/\r\n/g, "\n");
  return {
    name,
    kind: "text",
    text: text.slice(0, TEXT_CAP),
    ...(text.length > TEXT_CAP ? { truncated: true } : {}),
  };
}

/** The note the model gets beside the request (a system message, like saved-work receipts). */
export function fileNote(file: AttachedFile): string {
  // The note never reads a PDF's bytes: leave them out of the call.
  const { name, kind, text, truncated } = file;
  return coreCall("content.file_note", { name, kind, text, truncated }, TEXT_CAP);
}
