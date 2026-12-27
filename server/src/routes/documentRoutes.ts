import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { requireRole } from '../middleware/authMiddleware.js';
import { uploadDocumentHandler } from '../controllers/documentController.js';
import {
  listClientDocuments,
  storeDocument,
  getClientDocument,
  streamClientDocumentFile,
  updateClientDocument,
  analyzeClientDocument,
  getDocumentMessages,
  askDocumentQuestion,
  clearDocumentMessages,
  deleteClientDocument
} from '../controllers/clientDocumentController.js';
import { uploadMiddleware } from '../services/documentEngineService.js';

const router = Router();

/** Wraps multer so file-size/type errors return clean JSON 413/400 responses. */
function handleUpload(req: Request, res: Response, next: NextFunction) {
  uploadMiddleware.single('file')(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Payload Too Large', message: 'File size exceeds the 10 MB limit.' });
    }
    const status = err.statusCode || 400;
    return res.status(status).json({ error: 'Invalid Upload', message: err.message || 'File upload failed.' });
  });
}

// Store-only upload endpoints (never auto-trigger AI analysis).
router.post('/upload', requireRole('CLIENT'), handleUpload, uploadDocumentHandler);
router.post('/', requireRole('CLIENT'), handleUpload, storeDocument);

// List + search + filter + dynamic counts.
router.get('/', requireRole('CLIENT'), listClientDocuments);

// Single document metadata, file streaming (preview/download), rename/recategorize, delete.
router.get('/:docId', requireRole('CLIENT'), getClientDocument);
router.get('/:docId/file', requireRole('CLIENT'), streamClientDocumentFile);
router.patch('/:docId', requireRole('CLIENT'), updateClientDocument);
router.delete('/:docId', requireRole('CLIENT'), deleteClientDocument);

// Explicit Document Intelligence (Groq + real text extraction/OCR).
router.post('/:docId/analyze', requireRole('CLIENT'), analyzeClientDocument);

// Contextual "Ask NYAYAI About This Document" chat (persisted per document).
router.get('/:docId/messages', requireRole('CLIENT'), getDocumentMessages);
router.post('/:docId/ask', requireRole('CLIENT'), askDocumentQuestion);
router.delete('/:docId/messages', requireRole('CLIENT'), clearDocumentMessages);

export default router;
