import { Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import type { DocumentRecord } from '../db/types.js';
import type { DocumentCategory } from '../types/index.js';
import { db } from '../db/database.js';
import { logger } from '../utils/logger.js';
import {
  analyzeStoredDocument,
  loadStoredDocumentBytes,
  parseStoredAnalysis
} from '../services/documentEngineService.js';
import {
  extractDocumentText,
  formatFileSize,
  generateStorageKey,
  inferInitialCategoryFromFilename,
  removeVaultFile,
  sanitizeDisplayFilename,
  selectRelevantDocumentContext,
  validateUploadedFile,
  writeVaultFile
} from '../services/documentTextService.js';
import { answerDocumentQuestionWithGroq } from '../services/groqService.js';

const VALID_CATEGORIES = new Set<DocumentCategory>(['IDENTITY', 'CASE_DOCUMENT', 'SUPPORTING_EVIDENCE', 'PERSONAL']);

function serializeDocument(record: DocumentRecord) {
  let analysis: any = null;
  if (record.analysis) {
    try {
      analysis = typeof record.analysis === 'string' ? JSON.parse(record.analysis) : record.analysis;
    } catch {
      analysis = parseStoredAnalysis(record.analysis);
    }
  }
  const textLen = (record.extracted_text || '').length;
  const pageMatches = (record.extracted_text || '').match(/\[Page \d+/g);
  return {
    id: record.id,
    client_id: record.client_id,
    case_id: record.case_id,
    name: record.name,
    size: record.size,
    size_bytes: record.size_bytes ?? null,
    type: record.type,
    category: record.category || 'PERSONAL',
    document_type: record.document_type || 'Document',
    summary: record.summary || '',
    upload_date: record.upload_date,
    analysis_status: record.analysis_status || 'STORED',
    analysis,
    extraction_status: record.extraction_status || 'NOT_EXTRACTED',
    extraction_engine: record.extraction_engine || null,
    has_file: Boolean(record.storage_key),
    has_extracted_text: textLen > 0,
    text_length: textLen,
    page_count: pageMatches ? pageMatches.length : (textLen > 0 ? 1 : 0),
    created_at: record.created_at,
    updated_at: record.updated_at
  };
}

function serializeMessage(m: { id: string; doc_id: string; role: 'user' | 'assistant'; content: string; citations?: string | null; created_at: string }) {
  let citations: string[] = [];
  if (m.citations) {
    try {
      citations = JSON.parse(m.citations);
    } catch {
      citations = [];
    }
  }
  return {
    id: m.id,
    docId: m.doc_id,
    role: m.role,
    content: m.content,
    citations,
    createdAt: m.created_at
  };
}

export async function listClientDocuments(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    }

    const allRecords = await db.getDocumentsForClient(user.id);

    // Dynamic counts across ALL of this client's documents (not filtered subset).
    const counts: Record<string, number> = {
      ALL: allRecords.length,
      IDENTITY: 0,
      CASE_DOCUMENT: 0,
      SUPPORTING_EVIDENCE: 0,
      PERSONAL: 0
    };
    for (const r of allRecords) {
      const cat = VALID_CATEGORIES.has(r.category as DocumentCategory) ? r.category : 'PERSONAL';
      counts[cat] = (counts[cat] || 0) + 1;
    }

    // Apply optional server-side search & filters.
    const categoryFilter = String(req.query.category || '').toUpperCase().trim();
    const search = String(req.query.search || '').toLowerCase().trim();
    const statusFilter = String(req.query.status || '').toUpperCase().trim();
    const fileTypeFilter = String(req.query.fileType || '').toLowerCase().trim();
    const dateFrom = String(req.query.dateFrom || '').trim();
    const dateTo = String(req.query.dateTo || '').trim();

    let filtered = allRecords;

    if (categoryFilter && categoryFilter !== 'ALL') {
      filtered = filtered.filter(d => (d.category || 'PERSONAL').toUpperCase() === categoryFilter);
    }

    if (statusFilter && statusFilter !== 'ALL') {
      filtered = filtered.filter(d => (d.analysis_status || 'STORED').toUpperCase() === statusFilter);
    }

    if (fileTypeFilter && fileTypeFilter !== 'all') {
      filtered = filtered.filter(d => {
        const mime = (d.type || '').toLowerCase();
        const ext = (d.name || '').toLowerCase();
        if (fileTypeFilter === 'pdf') return mime.includes('pdf') || ext.endsWith('.pdf');
        if (fileTypeFilter === 'image') return mime.startsWith('image/') || /\.(png|jpe?g)$/.test(ext);
        if (fileTypeFilter === 'png') return mime.includes('png') || ext.endsWith('.png');
        if (fileTypeFilter === 'jpg' || fileTypeFilter === 'jpeg') return mime.includes('jpeg') || mime.includes('jpg') || /\.jpe?g$/.test(ext);
        return true;
      });
    }

    if (dateFrom) {
      const fromTs = new Date(dateFrom).getTime();
      if (!Number.isNaN(fromTs)) {
        filtered = filtered.filter(d => new Date(d.upload_date || d.created_at).getTime() >= fromTs);
      }
    }

    if (dateTo) {
      const toTs = new Date(dateTo).getTime() + 86400000 - 1;
      if (!Number.isNaN(toTs)) {
        filtered = filtered.filter(d => new Date(d.upload_date || d.created_at).getTime() <= toTs);
      }
    }

    if (search) {
      filtered = filtered.filter(d => {
        let analysisTitle = '';
        let analysisFacts = '';
        if (d.analysis) {
          try {
            const parsed = JSON.parse(d.analysis);
            analysisTitle = `${parsed.documentTitle || ''} ${parsed.documentType || ''}`;
            analysisFacts = (parsed.extractedCaseFacts || []).join(' ');
          } catch {
            // ignore
          }
        }
        const haystack = [
          d.name,
          d.document_type,
          d.category,
          d.summary,
          analysisTitle,
          analysisFacts,
          d.extracted_text || ''
        ].join(' ').toLowerCase();
        return haystack.includes(search);
      });
    }

    return res.status(200).json({
      success: true,
      documents: filtered.map(serializeDocument),
      total: allRecords.length,
      filteredCount: filtered.length,
      counts
    });
  } catch (err) {
    next(err);
  }
}

export async function storeDocument(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user || user.role !== 'CLIENT') {
      return res.status(403).json({ error: 'Forbidden', message: 'Only clients can store documents.' });
    }

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'A real document file is required (multipart/form-data field "file"). Supported formats: PDF, PNG, JPG, JPEG (max 10 MB).'
      });
    }

    const validation = validateUploadedFile(req.file.buffer, req.file.originalname, req.file.mimetype);
    if (!validation.ok) {
      return res.status(400).json({ error: 'Invalid File', message: validation.error });
    }

    const safeName = sanitizeDisplayFilename(req.file.originalname);
    const sizeBytes = req.file.buffer.length;
    const formattedSize = formatFileSize(sizeBytes);
    const storageKey = generateStorageKey(safeName);

    const requestedCategory = String(req.body?.category || '').toUpperCase().trim();
    const category: DocumentCategory = VALID_CATEGORIES.has(requestedCategory as DocumentCategory)
      ? (requestedCategory as DocumentCategory)
      : inferInitialCategoryFromFilename(safeName, validation.mimeType);

    const documentType = sanitizeDocumentType(validation.mimeType, category);

    let linkedCaseId: string | null = null;
    if (req.body?.caseId && typeof req.body.caseId === 'string' && req.body.caseId.trim()) {
      const owned = await db.findCaseByIdAndClient(req.body.caseId.trim(), user.id);
      if (owned) linkedCaseId = owned.id;
    }

    // Persist bytes securely to disk (never using user-supplied path) AND Postgres document_files.
    const docId = `doc-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    writeVaultFile(storageKey, req.file.buffer);

    let created: DocumentRecord;
    try {
      created = await db.createDocument({
        id: docId,
        client_id: user.id,
        case_id: linkedCaseId,
        name: safeName,
        size: formattedSize,
        size_bytes: sizeBytes,
        type: validation.mimeType,
        category,
        document_type: documentType,
        summary: '',
        upload_date: now,
        analysis_status: 'STORED',
        analysis: null,
        storage_key: storageKey,
        extracted_text: null,
        extraction_engine: null,
        extraction_status: 'NOT_EXTRACTED',
        created_at: now,
        updated_at: now
      });
      await db.saveDocumentFile(docId, validation.mimeType, req.file.buffer);
    } catch (dbErr) {
      // Roll back disk file if DB write fails to preserve consistency.
      removeVaultFile(storageKey);
      throw dbErr;
    }

    logger.info(`Stored document ${created.id} for client ${user.id} (bytes=${sizeBytes}, mime=${validation.mimeType}, category=${category}; no AI analysis triggered)`);
    return res.status(201).json({
      success: true,
      message: 'Document stored securely. Analysis is only run when you explicitly click Analyze Document.',
      document: serializeDocument(created)
    });
  } catch (err) {
    next(err);
  }
}

function sanitizeDocumentType(mimeType: string, category: DocumentCategory): string {
  const lower = (mimeType || '').toLowerCase();
  if (category === 'IDENTITY') return 'Identity Document';
  if (lower.startsWith('image/')) return 'Image Document';
  if (lower.includes('pdf')) return 'PDF Document';
  return 'Uploaded Document';
}

export async function getClientDocument(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    }
    const docId = req.params.docId as string;
    const record = await db.findDocumentByIdAndClient(docId, user.id);
    if (!record) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }
    return res.status(200).json({ success: true, document: serializeDocument(record) });
  } catch (err) {
    next(err);
  }
}

export async function streamClientDocumentFile(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    }
    const docId = req.params.docId as string;
    const record = await db.findDocumentByIdAndClient(docId, user.id);
    if (!record) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }

    const fileData = await loadStoredDocumentBytes(record);
    if (!fileData) {
      return res.status(404).json({ error: 'File Missing', message: 'The stored file bytes are no longer available. Please re-upload this document.' });
    }

    const safeName = sanitizeDisplayFilename(record.name).replace(/"/g, '');
    const isDownload = String(req.query.download || '') === '1';

    res.setHeader('Content-Type', fileData.mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', String(fileData.buffer.length));
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(fileData.buffer);
  } catch (err) {
    next(err);
  }
}

export async function updateClientDocument(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user || user.role !== 'CLIENT') {
      return res.status(403).json({ error: 'Forbidden', message: 'Only clients can update their documents.' });
    }
    const docId = req.params.docId as string;
    const existing = await db.findDocumentByIdAndClient(docId, user.id);
    if (!existing) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }

    const updates: Partial<Pick<DocumentRecord, 'name' | 'category' | 'document_type' | 'case_id'>> = {};

    if (req.body?.name !== undefined) {
      const cleaned = sanitizeDisplayFilename(String(req.body.name || ''));
      if (!cleaned) {
        return res.status(400).json({ error: 'Bad Request', message: 'Document name cannot be empty.' });
      }
      updates.name = cleaned;
    }

    if (req.body?.category !== undefined) {
      const cat = String(req.body.category || '').toUpperCase().trim() as DocumentCategory;
      if (!VALID_CATEGORIES.has(cat)) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Invalid category. Allowed: IDENTITY, CASE_DOCUMENT, SUPPORTING_EVIDENCE, PERSONAL.'
        });
      }
      updates.category = cat;
    }

    if (req.body?.caseId !== undefined) {
      if (req.body.caseId === null || req.body.caseId === '') {
        updates.case_id = null;
      } else {
        const owned = await db.findCaseByIdAndClient(String(req.body.caseId), user.id);
        if (!owned) {
          return res.status(404).json({ error: 'Not Found', message: 'Target case not found or not owned by you.' });
        }
        updates.case_id = owned.id;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'Bad Request', message: 'No valid update fields provided.' });
    }

    const updated = await db.updateDocument(docId, user.id, updates);
    if (!updated) {
      return res.status(404).json({ error: 'Not Found', message: 'Document could not be updated.' });
    }

    return res.status(200).json({ success: true, document: serializeDocument(updated) });
  } catch (err) {
    next(err);
  }
}

export async function analyzeClientDocument(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user || user.role !== 'CLIENT') {
      return res.status(403).json({ error: 'Forbidden', message: 'Only clients can analyze their documents.' });
    }

    const docId = req.params.docId as string;
    const record = await db.findDocumentByIdAndClient(docId, user.id);
    if (!record) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }

    const force = Boolean(req.body && req.body.force === true);
    const caseRecord = record.case_id ? await db.findCaseByIdAndClient(record.case_id, user.id) : undefined;

    const result = await analyzeStoredDocument(record, caseRecord, { force });

    if (!result.ok) {
      return res.status(result.statusCode).json({
        success: false,
        error: result.error || 'Document analysis failed.',
        message: result.error || 'Document analysis failed.',
        analysis: result.analysis,
        analysisStatus: 'FAILED',
        document: result.document ? serializeDocument(result.document) : undefined
      });
    }

    return res.status(200).json({
      success: true,
      analysis: result.analysis,
      analysisStatus: result.analysis.analysisStatus,
      caseId: record.case_id,
      alreadyAnalyzed: result.alreadyAnalyzed,
      document: result.document ? serializeDocument(result.document) : serializeDocument(record)
    });
  } catch (err) {
    next(err);
  }
}

export async function getDocumentMessages(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    }
    const docId = req.params.docId as string;
    const record = await db.findDocumentByIdAndClient(docId, user.id);
    if (!record) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }
    const messages = await db.getDocumentMessages(docId, user.id);
    return res.status(200).json({ success: true, messages: messages.map(serializeMessage) });
  } catch (err) {
    next(err);
  }
}

export async function askDocumentQuestion(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user || user.role !== 'CLIENT') {
      return res.status(403).json({ error: 'Forbidden', message: 'Only clients can query their documents.' });
    }
    const docId = req.params.docId as string;
    const question = String(req.body?.question || req.body?.message || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'Bad Request', message: 'A non-empty question is required.' });
    }

    const record = await db.findDocumentByIdAndClient(docId, user.id);
    if (!record) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }

    // Ensure extracted text is available (extract on demand when user explicitly asks a question).
    let extractedText = record.extracted_text || '';
    if (!extractedText) {
      const fileData = await loadStoredDocumentBytes(record);
      if (!fileData) {
        return res.status(422).json({
          error: 'File Missing',
          message: 'The uploaded document file is not available in storage. Please re-upload it.'
        });
      }
      const extraction = await extractDocumentText(fileData.buffer, record.name, fileData.mimeType);
      await db.updateDocumentExtraction(docId, user.id, extraction.text, extraction.engine, extraction.status);
      extractedText = extraction.text;
      if (!extractedText || extraction.status === 'EMPTY' || extraction.status === 'FAILED') {
        return res.status(422).json({
          error: 'Unreadable Document',
          message: extraction.error || 'No readable text could be extracted from this document to answer questions.'
        });
      }
    }

    const { context, citedPages } = selectRelevantDocumentContext(extractedText, question, 7000);
    let analysisSummary = record.summary || '';
    if (record.analysis && record.analysis_status === 'ANALYZED') {
      try {
        const parsed = JSON.parse(record.analysis);
        analysisSummary = parsed.summary || analysisSummary;
      } catch {
        // ignore
      }
    }

    const existingHistory = await db.getDocumentMessages(docId, user.id);
    const { answer, model } = await answerDocumentQuestionWithGroq({
      filename: record.name,
      documentType: record.document_type,
      category: record.category,
      analysisSummary,
      documentContext: context,
      citedPages,
      question,
      history: existingHistory.map(m => ({ role: m.role, content: m.content }))
    });

    const userMsg = await db.addDocumentMessage({
      id: `dmsg-${randomUUID().slice(0, 10)}`,
      doc_id: docId,
      client_id: user.id,
      role: 'user',
      content: question,
      citations: null,
      created_at: new Date().toISOString()
    });

    const assistantMsg = await db.addDocumentMessage({
      id: `dmsg-${randomUUID().slice(0, 10)}`,
      doc_id: docId,
      client_id: user.id,
      role: 'assistant',
      content: answer,
      citations: JSON.stringify(citedPages),
      created_at: new Date(Date.now() + 1).toISOString()
    });

    const allMessages = await db.getDocumentMessages(docId, user.id);
    return res.status(200).json({
      success: true,
      answer,
      citations: citedPages,
      model,
      userMessage: serializeMessage(userMsg),
      assistantMessage: serializeMessage(assistantMsg),
      messages: allMessages.map(serializeMessage)
    });
  } catch (err: any) {
    logger.error(`Ask document error: ${err.message}`);
    return res.status(502).json({
      success: false,
      error: err.message || 'Failed to generate answer from Groq.',
      message: err.message || 'Failed to generate answer from Groq.'
    });
  }
}

export async function clearDocumentMessages(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    }
    const docId = req.params.docId as string;
    const record = await db.findDocumentByIdAndClient(docId, user.id);
    if (!record) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }
    await db.clearDocumentMessages(docId, user.id);
    return res.status(200).json({ success: true, message: 'Conversation cleared.' });
  } catch (err) {
    next(err);
  }
}

export async function deleteClientDocument(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    }
    const docId = req.params.docId as string;
    const existing = await db.findDocumentByIdAndClient(docId, user.id);
    if (!existing) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }

    const deleted = await db.deleteDocument(docId, user.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Not Found', message: `Document ${docId} not found or does not belong to you.` });
    }

    // Safely unlink stored disk file (ignores missing file; logs warning on error).
    removeVaultFile(existing.storage_key);

    logger.info(`Deleted document ${docId} for client ${user.id}`);
    return res.status(200).json({ success: true, message: 'Document deleted permanently.' });
  } catch (err) {
    next(err);
  }
}
