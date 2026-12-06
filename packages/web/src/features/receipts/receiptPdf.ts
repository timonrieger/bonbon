import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ContentType } from '@/api';
import { formatBytes, MAX_UPLOAD_BYTES } from './receiptImage';

export function isPdfCandidate(file: File): boolean {
  return file.type === ContentType.ApplicationPdf || file.name.toLowerCase().endsWith('.pdf');
}

async function countPages(file: File, signal: AbortSignal): Promise<number> {
  // pdf.js is loaded only for a PDF selection and parses in its own worker.
  const pdfjs = await import('pdfjs-dist').catch(() => {
    throw new Error('Die PDF-Prüfung konnte nicht gestartet werden.');
  });
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const cancel = () => void task.destroy();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return (await task.promise).numPages;
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      error instanceof Error && error.name === 'PasswordException'
        ? 'Verschlüsselte oder passwortgeschützte PDFs werden nicht unterstützt.'
        : 'Das PDF konnte nicht gelesen werden. Bitte wähle ein gültiges PDF.'
    );
  } finally {
    signal.removeEventListener('abort', cancel);
    void task.destroy();
  }
}

export async function validateReceiptPdf(file: File, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  // No check of file.type: systems report .pdf files as application/x-pdf, octet-stream or
  // nothing (#78). pdf.js reading exactly one page is the check; the upload is always sent as
  // application/pdf.
  if (!file.size) throw new Error('Die PDF-Datei ist leer.');
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(
      `Das PDF ist zu gross (${formatBytes(file.size)}). Erlaubt sind höchstens 5 MB.`
    );
  }

  const pages = await countPages(file, signal);
  signal.throwIfAborted();
  if (pages === 0) throw new Error('Das PDF enthält keine Seite.');
  if (pages > 1) throw new Error('Das PDF darf nur eine Seite enthalten.');
}
