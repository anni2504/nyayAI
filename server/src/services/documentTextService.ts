import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { extractPdfText } from './legalIngestion/textExtractor.js';
import { logger } from '../utils/logger.js';

// Import pdf-parse/lib/pdf-parse.js directly to avoid the test-file read bug in pdf-parse@1.1.1's index.js.
import pdfParse from 'pdf-parse/lib/pdf-parse.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg']);
export const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg'
]);

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

export const VAULT_UPLOAD_DIR = process.env.VERCEL === '1'
  ? path.join(os.tmpdir(), 'nyayai-vault')
  : path.join(process.cwd(), 'uploads', 'vault');

export function ensureVaultDir(): void {
  if (!fs.existsSync(VAULT_UPLOAD_DIR)) {
    fs.mkdirSync(VAULT_UPLOAD_DIR, { recursive: true });
  }
}

/** Sanitize a user-supplied filename for display/headers without allowing path traversal or control chars. */
export function sanitizeDisplayFilename(raw: string): string {
  const base = path.basename(String(raw || 'document')).replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').trim();
  const safe = base.replace(/^\.+/, '') || 'document';
  return safe.slice(0, 180);
}

/** Build a safe, non-guessable storage key (UUID + validated extension). Never embeds user text. */
export function generateStorageKey(originalname: string): string {
  const ext = path.extname(originalname || '').toLowerCase();
  const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
  return `${randomUUID()}${safeExt}`;
}

export function resolveVaultPath(storageKey: string): string | null {
  if (!storageKey || typeof storageKey !== 'string') return null;
  const safeName = path.basename(storageKey);
  if (safeName !== storageKey || !/^[a-zA-Z0-9._-]+$/.test(safeName)) return null;
  const full = path.resolve(VAULT_UPLOAD_DIR, safeName);
  const root = path.resolve(VAULT_UPLOAD_DIR) + path.sep;
  if (!full.startsWith(root)) return null;
  return full;
}

export function writeVaultFile(storageKey: string, content: Buffer): string {
  ensureVaultDir();
  const full = resolveVaultPath(storageKey);
  if (!full) throw new Error('Invalid storage key');
  fs.writeFileSync(full, content, { mode: 0o600 });
  return full;
}

export function readVaultFile(storageKey: string): Buffer | null {
  const full = resolveVaultPath(storageKey);
  if (!full) return null;
  try {
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full);
  } catch (err: any) {
    logger.warn(`Failed to read vault file ${storageKey}: ${err.message}`);
    return null;
  }
}

export function removeVaultFile(storageKey: string | null | undefined): boolean {
  if (!storageKey) return false;
  const full = resolveVaultPath(storageKey);
  if (!full) return false;
  try {
    if (fs.existsSync(full)) {
      fs.unlinkSync(full);
      return true;
    }
    return false;
  } catch (err: any) {
    logger.warn(`Failed to unlink vault file ${storageKey}: ${err.message}`);
    return false;
  }
}

/** Validate file extension, MIME type, size, and actual file header magic bytes. */
export function validateUploadedFile(buffer: Buffer, originalname: string, mimetype: string): { ok: true; mimeType: string; ext: string } | { ok: false; error: string } {
  const ext = path.extname(originalname || '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, error: `Invalid file format "${ext || 'unknown'}". Supported formats: PDF, PNG, JPG, JPEG.` };
  }

  const normalizedMime = (mimetype || '').toLowerCase();
  if (normalizedMime && normalizedMime !== 'application/octet-stream' && !ALLOWED_MIME_TYPES.has(normalizedMime)) {
    return { ok: false, error: `Invalid MIME type "${mimetype}". Supported formats: PDF, PNG, JPG, JPEG.` };
  }

  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }

  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { ok: false, error: 'File size exceeds the 10 MB limit.' };
  }

  // Magic-byte signature checks to block disguised executables / renamed files.
  if (ext === '.pdf') {
    const header = buffer.subarray(0, 1024).toString('ascii');
    if (!header.includes('%PDF-')) {
      return { ok: false, error: 'File is not a valid PDF document (invalid file signature).' };
    }
  } else if (ext === '.png') {
    const isPng = buffer.length >= 8 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
      buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
    if (!isPng) {
      return { ok: false, error: 'File is not a valid PNG image (invalid file signature).' };
    }
  } else if (ext === '.jpg' || ext === '.jpeg') {
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (!isJpeg) {
      return { ok: false, error: 'File is not a valid JPEG image (invalid file signature).' };
    }
  }

  return { ok: true, mimeType: MIME_BY_EXT[ext] || 'application/octet-stream', ext };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Lightweight, non-AI default category suggestion used strictly on upload when user chooses Auto.
 *  Never calls Groq and never blindly forces PDFs into CASE_DOCUMENT. */
export function inferInitialCategoryFromFilename(filename: string, mimeType: string): 'IDENTITY' | 'CASE_DOCUMENT' | 'SUPPORTING_EVIDENCE' | 'PERSONAL' {
  const lower = (filename || '').toLowerCase().replace(/[_\-.]+/g, ' ');
  if (/\b(aadhaar|aadhar|pan\s+card|passport|voter\s+id|driving\s+licen[cs]e|dl|kyc|identity)\b/.test(lower)) {
    return 'IDENTITY';
  }
  if (/\b(resume|cv|biodata|cover\s+letter|handbook|notes|salary|payslip|offer\s+letter|degree|certificate|marksheet|education|portfolio|profile)\b/.test(lower)) {
    return 'PERSONAL';
  }
  if (/\b(fir|csr|complaint|petition|notice|summons|order|judgment|judgement|plaint|affidavit|agreement|deed|contract|rera|charge\s+sheet|vakalatnama|writ|appeal|legal|court|bail|suit)\b/.test(lower)) {
    return 'CASE_DOCUMENT';
  }
  if (/\b(receipt|invoice|bill|statement|bank|screenshot|chat|whatsapp|email|photo|image|medical|hospital|report|prescription|evidence|proof|transaction|payment)\b/.test(lower) || (mimeType || '').startsWith('image/')) {
    return 'SUPPORTING_EVIDENCE';
  }
  // Safe neutral default for unclassified documents (never assume every PDF is a legal case doc).
  return 'PERSONAL';
}

export interface DocumentExtractionOutput {
  text: string;
  pages: Array<{ page: number; text: string }>;
  pageCount: number;
  engine: string;
  status: 'EXTRACTED' | 'OCR_EXTRACTED' | 'EMPTY' | 'FAILED';
  ocrUsed: boolean;
  error?: string;
}

/** Extract embedded JPEG images inside scanned PDFs so tesseract.js can OCR them without native poppler/ghostscript. */
function extractEmbeddedJpegsFromPdf(buffer: Buffer, maxImages = 5): Buffer[] {
  const images: Buffer[] = [];
  let offset = 0;
  while (offset < buffer.length - 4 && images.length < maxImages) {
    const start = buffer.indexOf(Buffer.from([0xff, 0xd8, 0xff]), offset);
    if (start === -1) break;
    const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), start + 3);
    if (end === -1) break;
    const candidate = buffer.subarray(start, end + 2);
    // Skip tiny thumbnails/icons; keep meaningful page scans (>= 2 KB).
    if (candidate.length >= 2048) {
      images.push(Buffer.from(candidate));
    }
    offset = end + 2;
  }
  return images;
}

async function runTesseractOcr(imageBuffer: Buffer): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng');
  try {
    const result = await worker.recognize(imageBuffer);
    return (result?.data?.text || '').replace(/\r\n/g, '\n').trim();
  } finally {
    await worker.terminate();
  }
}

/** Extract real text from a stored PDF or image buffer. Handles multi-page PDFs, scanned PDFs (embedded JPEG OCR), and PNG/JPG OCR. */
export async function extractDocumentText(
  buffer: Buffer,
  filename: string,
  mimeType: string
): Promise<DocumentExtractionOutput> {
  const ext = path.extname(filename || '').toLowerCase();
  const isPdf = ext === '.pdf' || (mimeType || '').toLowerCase() === 'application/pdf';
  const isImage = ['.png', '.jpg', '.jpeg'].includes(ext) || (mimeType || '').toLowerCase().startsWith('image/');

  if (isImage) {
    try {
      const text = await runTesseractOcr(buffer);
      if (!text || text.replace(/\s+/g, '').length < 3) {
        return {
          text: '',
          pages: [],
          pageCount: 1,
          engine: 'tesseract.js',
          status: 'EMPTY',
          ocrUsed: true,
          error: 'No readable text could be detected in this image. Please upload a clearer, higher-resolution scan.'
        };
      }
      return {
        text: `[Page 1]\n${text}`,
        pages: [{ page: 1, text }],
        pageCount: 1,
        engine: 'tesseract.js',
        status: 'OCR_EXTRACTED',
        ocrUsed: true
      };
    } catch (err: any) {
      logger.warn(`Image OCR failed: ${err.message}`);
      return {
        text: '',
        pages: [],
        pageCount: 1,
        engine: 'tesseract.js',
        status: 'FAILED',
        ocrUsed: true,
        error: `Image OCR failed: ${err.message}`
      };
    }
  }

  if (isPdf) {
    // 1. Primary PDF text extraction using pdf-parse with per-page markers.
    try {
      const pages: Array<{ page: number; text: string }> = [];
      let pageCounter = 0;
      const parsed = await pdfParse(buffer, {
        pagerender: async (pageData: any) => {
          pageCounter += 1;
          const textContent = await pageData.getTextContent({ normalizeWhitespace: true });
          const strings: string[] = [];
          let lastY: number | null = null;
          for (const item of textContent.items || []) {
            if (typeof item.str !== 'string') continue;
            if (lastY !== null && item.transform && Math.abs(item.transform[5] - lastY) > 4) {
              strings.push('\n');
            }
            strings.push(item.str);
            if (item.transform) lastY = item.transform[5];
          }
          const pageText = strings.join(' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
          pages.push({ page: pageCounter, text: pageText });
          return pageText;
        }
      });

      const nonEmptyPages = pages.filter(p => p.text.replace(/\s+/g, '').length > 0);
      const combined = nonEmptyPages.map(p => `[Page ${p.page}]\n${p.text}`).join('\n\n').trim();
      const rawFallback = (parsed.text || '').trim();

      if (combined.replace(/\s+/g, '').length >= 10) {
        return {
          text: combined,
          pages: nonEmptyPages,
          pageCount: parsed.numpages || pages.length || 1,
          engine: 'pdf-parse',
          status: 'EXTRACTED',
          ocrUsed: false
        };
      }

      if (rawFallback.replace(/\s+/g, '').length >= 10) {
        return {
          text: `[Page 1]\n${rawFallback}`,
          pages: [{ page: 1, text: rawFallback }],
          pageCount: parsed.numpages || 1,
          engine: 'pdf-parse',
          status: 'EXTRACTED',
          ocrUsed: false
        };
      }
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (/password|encrypted/i.test(msg)) {
        return {
          text: '',
          pages: [],
          pageCount: 0,
          engine: 'pdf-parse',
          status: 'FAILED',
          ocrUsed: false,
          error: 'This PDF is password-protected or encrypted. Please upload an unlocked copy.'
        };
      }
      logger.warn(`pdf-parse failed, trying fallback extractor: ${msg}`);
    }

    // 2. Fallback: existing self-contained zlib Flate PDF text extractor.
    try {
      const fallback = extractPdfText(buffer, filename);
      if (fallback.text && fallback.text.replace(/\s+/g, '').length >= 10) {
        const nonEmpty = fallback.pages.filter(p => p.text.trim().length > 0);
        const formatted = nonEmpty.map(p => `[Page ${p.page}]\n${p.text}`).join('\n\n').trim();
        return {
          text: formatted || fallback.text,
          pages: nonEmpty,
          pageCount: fallback.pages.length || 1,
          engine: fallback.engine,
          status: 'EXTRACTED',
          ocrUsed: false
        };
      }
    } catch (err: any) {
      logger.warn(`Fallback zlib PDF extractor failed: ${err.message}`);
    }

    // 3. Scanned PDF OCR: extract embedded JPEG page scans and OCR them via tesseract.js.
    const embeddedJpegs = extractEmbeddedJpegsFromPdf(buffer, 5);
    if (embeddedJpegs.length > 0) {
      const ocrPages: Array<{ page: number; text: string }> = [];
      for (let i = 0; i < embeddedJpegs.length; i++) {
        try {
          const pageText = await runTesseractOcr(embeddedJpegs[i]);
          if (pageText && pageText.replace(/\s+/g, '').length >= 5) {
            ocrPages.push({ page: i + 1, text: pageText });
          }
        } catch (err: any) {
          logger.warn(`Scanned PDF OCR failed on embedded image ${i + 1}: ${err.message}`);
        }
      }
      if (ocrPages.length > 0) {
        return {
          text: ocrPages.map(p => `[Page ${p.page} — OCR]\n${p.text}`).join('\n\n'),
          pages: ocrPages,
          pageCount: ocrPages.length,
          engine: 'tesseract-pdf-ocr',
          status: 'OCR_EXTRACTED',
          ocrUsed: true
        };
      }
    }

    // Honest failure: PDF has no readable text layer and no OCR-able embedded JPEG scans.
    return {
      text: '',
      pages: [],
      pageCount: 0,
      engine: 'pdf-parse',
      status: 'EMPTY',
      ocrUsed: embeddedJpegs.length > 0,
      error: embeddedJpegs.length > 0
        ? 'This scanned PDF could not be read reliably via OCR. Please upload a clearer scan or PNG/JPG image.'
        : 'This PDF appears to be unreadable, corrupted, or a scanned image PDF without embedded readable text/JPEG layers. Please upload a text-searchable PDF or PNG/JPG image of the pages.'
    };
  }

  return {
    text: '',
    pages: [],
    pageCount: 0,
    engine: 'none',
    status: 'FAILED',
    ocrUsed: false,
    error: `Unsupported file type for text extraction: ${ext || mimeType}`
  };
}

/** Chunk large extracted text into overlapping segments and pick the most relevant chunks for a user query. */
export function selectRelevantDocumentContext(
  extractedText: string,
  query: string,
  maxChars = 7000
): { context: string; citedPages: string[] } {
  const full = (extractedText || '').trim();
  if (!full) return { context: '', citedPages: [] };

  const extractPages = (txt: string): string[] => {
    const matches = txt.match(/\[Page \d+(?:[^\]]*)\]/g) || [];
    return Array.from(new Set(matches.map(m => m.replace(/[\[\]]/g, '').trim())));
  };

  if (full.length <= maxChars) {
    return { context: full, citedPages: extractPages(full) };
  }

  // Split by page markers first, then chunk long pages (~1200 chars).
  const rawSections = full.split(/(?=\[Page \d+)/g).map(s => s.trim()).filter(Boolean);
  const chunks: Array<{ id: number; pageLabel: string; text: string }> = [];
  let id = 0;

  for (const sec of rawSections) {
    const pageLabel = sec.match(/^\[([^\]]+)\]/)?.[1] || 'Section';
    if (sec.length <= 1400) {
      chunks.push({ id: id++, pageLabel, text: sec });
    } else {
      for (let pos = 0; pos < sec.length; pos += 1100) {
        const slice = sec.slice(pos, pos + 1350).trim();
        if (slice) {
          chunks.push({ id: id++, pageLabel, text: pos === 0 ? slice : `[${pageLabel} cont.]\n${slice}` });
        }
      }
    }
  }

  const stopWords = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'about', 'does', 'have', 'are', 'was', 'were', 'can', 'will', 'your', 'document', 'please', 'tell', 'show', 'explain', 'give', 'into', 'when', 'where', 'which', 'who', 'how']);
  const tokens = (query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !stopWords.has(w));

  const scored = chunks.map(c => {
    const hay = c.text.toLowerCase();
    let score = c.id === 0 ? 1.5 : 0; // slightly favor opening page for header/identity context
    for (const tok of tokens) {
      if (hay.includes(tok)) {
        const occurrences = Math.min(5, hay.split(tok).length - 1);
        score += 1 + occurrences * 0.4;
      }
    }
    return { ...c, score };
  });

  scored.sort((a, b) => b.score - a.score || a.id - b.id);

  const selected: typeof scored = [];
  let used = 0;
  for (const ch of scored) {
    if (used + ch.text.length + 4 > maxChars) {
      if (selected.length === 0) {
        selected.push({ ...ch, text: ch.text.slice(0, maxChars) });
      }
      continue;
    }
    selected.push(ch);
    used += ch.text.length + 4;
  }

  selected.sort((a, b) => a.id - b.id);
  const context = selected.map(s => s.text).join('\n\n');
  const citedPages = Array.from(new Set(selected.map(s => s.pageLabel)));
  return { context, citedPages };
}
