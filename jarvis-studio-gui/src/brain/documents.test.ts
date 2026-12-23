import { describe, expect, it } from "vitest";
import { officeKind, officeText } from "./documents";

/** A minimal ZIP (stored entries; one deflated when asked) holding the given parts. */
async function zip(parts: Record<string, string>, deflate = false): Promise<ArrayBuffer> {
  const enc = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(parts)) {
    const raw = enc.encode(body);
    let data = raw;
    let method = 0;
    if (deflate) {
      method = 8;
      const stream = new Blob([raw as BlobPart])
        .stream()
        .pipeThrough(new CompressionStream("deflate-raw"));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    const nameBytes = enc.encode(name);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(8, method, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, raw.length, true);
    head.setUint16(26, nameBytes.length, true);
    local.push(new Uint8Array(head.buffer), nameBytes, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(10, method, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, raw.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Object.keys(parts).length, true);
  end.setUint16(10, Object.keys(parts).length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...local, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of all) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out.buffer;
}

const docx = (deflate = false) =>
  zip(
    {
      "word/document.xml":
        `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>` +
        `<w:p><w:r><w:t>Fees &amp; dates</w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>Class 10</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>₹300</w:t></w:r></w:p>` +
        `<w:p/></w:body></w:document>`,
    },
    deflate,
  );

const xlsx = () =>
  zip({
    "xl/workbook.xml":
      `<workbook xmlns:r="x"><sheets><sheet name="Marks" r:id="rId1"/>` +
      `<sheet name="Fees" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst><si><t>Name</t></si><si><t>Ahtasham</t></si></sst>`,
    "xl/worksheets/sheet1.xml":
      `<worksheet><sheetData>` +
      `<row><c r="A1" t="s"><v>0</v></c><c r="C1"><v>42</v></c></row>` +
      `<row><c r="A2" t="s"><v>1</v></c><c r="B2" t="b"><v>1</v></c>` +
      `<c r="C2"><f>SUM(C1:C1)</f><v>42</v></c></row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml":
      `<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Paid</t></is></c>` +
      `<c r="B1"><v>1600</v></c></row></sheetData></worksheet>`,
  });

describe("office documents", () => {
  it("knows DOCX/XLSX by name or MIME, and rejects hostile names", () => {
    expect(officeKind("notice.DOCX")).toBe("docx");
    expect(officeKind("marks.xlsx", "application/octet-stream")).toBe("xlsx");
    expect(
      officeKind("scan", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ).toBe("docx");
    expect(officeKind("notice.docx.exe")).toBeNull();
    expect(officeKind("notice.docx\u0000")).toBeNull();
    expect(officeKind("old.doc")).toBeNull();
    expect(officeKind("old.xls")).toBeNull();
  });

  it("reads a DOCX's paragraphs, stored or deflated", async () => {
    for (const deflate of [false, true]) {
      expect(await officeText("notice.docx", await docx(deflate))).toBe(
        "Fees & dates\nClass 10\t₹300",
      );
    }
  });

  it("reads every XLSX sheet as tabbed rows with shared/inline/typed cells", async () => {
    expect(await officeText("marks.xlsx", await xlsx())).toBe(
      "## Marks\nName\t\t42\nAhtasham\tTRUE\t42\n\n## Fees\nPaid\t1600",
    );
  });

  it("fails plainly instead of returning binary rubbish", async () => {
    await expect(
      officeText("fake.docx", new TextEncoder().encode("not a zip").buffer),
    ).rejects.toThrow(/not a ZIP/);
    await expect(
      officeText("empty.xlsx", await zip({ "xl/workbook.xml": "<workbook/>" })),
    ).rejects.toThrow(/no sheets/);
    await expect(officeText("song.mp3", new ArrayBuffer(4))).rejects.toThrow(/not a DOCX or XLSX/);
  });
});
