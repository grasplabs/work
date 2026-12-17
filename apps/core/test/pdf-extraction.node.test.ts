import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { pdfMarkdown } from "../src/files/extractor/pdf.ts";
import { markdownMaxBytes } from "../src/files/extractor/plain-text.ts";
import { TooLargeError } from "../src/files/extractor/too-large.ts";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      path.join(import.meta.dirname, "fixtures/assets/uploads", `${name}.pdf`)
    )
  );

/** A single page of ASCII PDF instructions, so byte offsets are string offsets. */
const pdfWithText = (content: string): Uint8Array => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2000 2000] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (const [index, object] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return new TextEncoder().encode(
    `${pdf}${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`
  );
};

/** Each line has 1,024 WinAnsi é characters and a line break. Fill the rest with ASCII. */
const fullPage = (extraBytes: number): Uint8Array => {
  const line = `(${"\\351".repeat(1024)}) Tj T*\n`;
  const lineBytes = 2 * 1024 + 1;
  const bodyBytes = markdownMaxBytes - "## Page 1\n\n".length;
  const lines = Math.floor(bodyBytes / lineBytes);
  const tail = "a".repeat((bodyBytes % lineBytes) + extraBytes);
  return pdfWithText(
    `BT /F1 1 Tf 0 1900 Td 2 TL ${line.repeat(lines)}(${tail}) Tj ET`
  );
};

describe("PDF extraction", () => {
  it("keeps line breaks and page boundaries without consuming the caller's bytes", async () => {
    const bytes = fixture("expense-policy");
    await expect(pdfMarkdown(bytes)).resolves.toBe(
      "## Page 1\n\nExpense policy\nSubmit receipts within thirty days.\n\n## Page 2\n\nMileage is reimbursed at the standard rate."
    );
    expect(bytes).toStrictEqual(fixture("expense-policy"));
  });

  it("keeps the heading and blank line of a page without text", async () => {
    await expect(pdfMarkdown(fixture("scan"))).resolves.toBe("## Page 1\n\n");
  });

  it("preserves spaces and line breaks carried by separate text items", async () => {
    const bytes = pdfWithText(
      "BT /F1 12 Tf 0 1900 Td 16 TL (  ) Tj T* (New  ) Tj ( York) Tj /F1 14 Tf (er) Tj T* /F1 12 Tf (Magazine) Tj T* ( ) Tj T* ET"
    );
    await expect(pdfMarkdown(bytes)).resolves.toBe(
      "## Page 1\n\nNew Yorker\nMagazine"
    );
  });

  it("counts headings, line breaks and UTF-8 bytes toward the inclusive limit", async () => {
    const markdown = await pdfMarkdown(fullPage(0));
    expect(new TextEncoder().encode(markdown).byteLength).toBe(
      markdownMaxBytes
    );
    await expect(pdfMarkdown(fullPage(1))).rejects.toThrow(TooLargeError);
  });
});
