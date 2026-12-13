/**
 * Reads the text layer of a PDF on this machine, with unpdf (a pdf.js build,
 * ADR-0010; chosen in S2 task 3, moved to the platform for S4 by ADR-0017
 * item 5). Nothing is sent anywhere. A PDF without a text layer (a scan or a
 * photo), a locked one, or a broken one is reported as such, so the document
 * goes to a person instead of disappearing (S2 design §3, S4 design §6).
 */
import { extractText, getDocumentProxy } from 'unpdf';

/**
 * What could be read from a document. `not_read` is a document that was
 * stored but not read (S2 keeps it for a second attachment).
 */
export type TextStatus = 'ok' | 'no_text' | 'encrypted' | 'corrupt' | 'too_large' | 'too_long' | 'not_read';

export const MAX_PAGES = 20;
export const MAX_CHARS = 20_000;
/** Below this many non-space characters a document is treated as a picture of text. */
export const MIN_TEXT_CHARS = 50;

export type PdfTextResult = { status: TextStatus; text: string | null; pages: number | null; detail?: string };

export async function readPdfText(bytes: Uint8Array | Buffer): Promise<PdfTextResult> {
  let pdf;
  try {
    // verbosity 0: pdf.js prints repair warnings to the console otherwise.
    pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  } catch (error) {
    const name = (error as { name?: string }).name ?? '';
    if (name === 'PasswordException') return { status: 'encrypted', text: null, pages: null, detail: 'the PDF asks for a password' };
    return { status: 'corrupt', text: null, pages: null, detail: `${name || 'Error'}: ${(error as Error).message}`.slice(0, 300) };
  }
  try {
    const pages = pdf.numPages;
    if (pages > MAX_PAGES) return { status: 'too_long', text: null, pages, detail: `${pages} pages; at most ${MAX_PAGES} are read` };
    const { text } = await extractText(pdf, { mergePages: true });
    const merged = Array.isArray(text) ? text.join('\n') : text;
    if (merged.length > MAX_CHARS) {
      return { status: 'too_long', text: null, pages, detail: `${merged.length} characters; at most ${MAX_CHARS} are read` };
    }
    if (merged.replace(/\s/g, '').length < MIN_TEXT_CHARS) {
      return { status: 'no_text', text: merged, pages, detail: 'almost no text: probably a scan or a photo' };
    }
    return { status: 'ok', text: merged, pages };
  } catch (error) {
    return { status: 'corrupt', text: null, pages: null, detail: `${(error as Error).message}`.slice(0, 300) };
  } finally {
    // Frees pdf.js memory; not in unpdf's published types, so reached through a narrow cast.
    await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}

/** The body of an email read as a document: the same "too little text" rule as a PDF. */
export function readBodyText(text: string | null): PdfTextResult {
  const value = (text ?? '').trim();
  if (value.length > MAX_CHARS) return { status: 'too_long', text: null, pages: null, detail: `${value.length} characters` };
  if (value.replace(/\s/g, '').length < MIN_TEXT_CHARS) {
    return { status: 'no_text', text: value, pages: null, detail: 'the email body has almost no text and no PDF is attached' };
  }
  return { status: 'ok', text: value, pages: null };
}
