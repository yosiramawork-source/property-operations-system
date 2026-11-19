/**
 * A tiny PDF writer for tests, fixtures and the vendor simulator (S2). It
 * writes PDF 1.4 by hand: Helvetica text at fixed positions, optional filled
 * rectangles, uncompressed content streams. No dependency, because the only
 * PDF library the project takes (unpdf) reads PDFs and does not write them.
 *
 * Not for production use: it supports exactly what synthetic invoices need,
 * plus the broken shapes the S2 tests must survive (image-only "scans" and a
 * password-protected file).
 */

export type PdfText = { x: number; y: number; text: string; size?: number; bold?: boolean };
export type PdfRect = { x: number; y: number; width: number; height: number; gray?: number };
export type PdfPageSpec = { texts?: PdfText[]; rects?: PdfRect[] };

export type PdfOptions = {
  /** Adds a standard security handler with a password nobody knows, so readers must refuse the file. */
  encrypted?: boolean;
};

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

/** PDF literal strings take Latin-1; anything else becomes "?" rather than broken bytes. */
function escapePdfText(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const safe = code >= 32 && code <= 126 ? char : code >= 160 && code <= 255 ? char : '?';
    out += safe === '\\' || safe === '(' || safe === ')' ? `\\${safe}` : safe;
  }
  return out;
}

function contentStream(page: PdfPageSpec): string {
  const parts: string[] = [];
  for (const rect of page.rects ?? []) {
    parts.push(`${(rect.gray ?? 0.5).toFixed(2)} g ${rect.x} ${rect.y} ${rect.width} ${rect.height} re f`);
  }
  for (const text of page.texts ?? []) {
    const font = text.bold ? 'F2' : 'F1';
    parts.push(`BT /${font} ${text.size ?? 10} Tf ${text.x} ${text.y} Td (${escapePdfText(text.text)}) Tj ET`);
  }
  return parts.join('\n');
}

export function buildPdf(pages: readonly PdfPageSpec[], options: PdfOptions = {}): Buffer {
  if (pages.length === 0) throw new Error('a PDF needs at least one page');
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalog = add('');
  const pagesRoot = add('');
  const fontRegular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  const pageIds: number[] = [];
  for (const page of pages) {
    const stream = contentStream(page);
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
          `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRoot} 0 R >>`;
  objects[pagesRoot - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let encrypt: number | null = null;
  if (options.encrypted) {
    // Revision 2 handler with owner/user entries that match no password: a
    // reader that tries the empty password fails and must ask for one.
    const filler = 'A5'.repeat(32);
    encrypt = add(`<< /Filter /Standard /V 1 /R 2 /O <${filler}> /U <${filler}> /P -44 >>`);
  }

  let body = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const id = '<0123456789ABCDEF0123456789ABCDEF>';
  body +=
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R` +
    (encrypt ? ` /Encrypt ${encrypt} 0 R /ID [${id} ${id}]` : '') +
    ` >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** Simple top-to-bottom layout: one line of text per entry, wrapping onto new pages. */
export function linesToPdf(lines: readonly (string | { text: string; size?: number; bold?: boolean })[], options: PdfOptions = {}): Buffer {
  const pages: PdfPageSpec[] = [];
  let current: PdfText[] = [];
  let y = PAGE_HEIGHT - 60;
  for (const line of lines) {
    const entry = typeof line === 'string' ? { text: line } : line;
    const size = entry.size ?? 10;
    if (y < 60) {
      pages.push({ texts: current });
      current = [];
      y = PAGE_HEIGHT - 60;
    }
    current.push({ x: 50, y, text: entry.text, size, bold: entry.bold });
    y -= size + 6;
  }
  pages.push({ texts: current });
  return buildPdf(pages, options);
}
