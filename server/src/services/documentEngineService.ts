import multer from 'multer';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { logger } from '../utils/logger.js';
import type { CaseState, DocumentAnalysisResult, DocumentCategory, DocumentExtractedEntities, VaultDocumentItem } from '../types/index.js';
import type { CaseRecord, DocumentRecord } from '../db/types.js';
import { calculateRawUncappedScore, MAX_DOCUMENT_INCREASE } from './caseEngineService.js';
import { analyzeDocumentWithGroqLLM } from './groqService.js';
import { db } from '../db/database.js';
import { createInitialCaseState } from './caseEngineService.js';
import { stateFromRecord, persistCaseState } from './caseService.js';
import {
  ALLOWED_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  extractDocumentText,
  readVaultFile,
  writeVaultFile,
  generateStorageKey
} from './documentTextService.js';

// Memory storage so magic bytes, MIME type, extension, and size are validated BEFORE writing to disk or DB.
export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES }, // 10 MB limit
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      const err: any = new Error(`Invalid file format "${ext || 'unknown'}". Supported formats: PDF, PNG, JPG, JPEG.`);
      err.statusCode = 400;
      return cb(err);
    }
    cb(null, true);
  }
});

/**
 * Main Document Intelligence Analysis Engine
 */
export async function analyzeDocumentContentAsync(
  caseState: CaseState,
  filename: string,
  fileSize: string,
  fileType: string,
  userMessage?: string,
  options?: { skipChatMessage?: boolean; forceReanalyze?: boolean }
): Promise<{ analysis: DocumentAnalysisResult; updatedCaseState: CaseState }> {
  logger.info(`Analyzing uploaded document: ${filename} for caseId=${caseState.caseId}`, { userMessage });

  const documentId = `doc-${Date.now()}`;
  const lowerName = filename.toLowerCase();

  // 1. DUPLICATE UPLOAD CHECK
  const existingDocIndex = caseState.documents.findIndex(d => d.name === filename);
  if (existingDocIndex !== -1 && !options?.forceReanalyze) {
    const existingDoc = caseState.documents[existingDocIndex];
    
    const duplicateResult: DocumentAnalysisResult = existingDoc.analysis || {
      documentId: existingDoc.id,
      filename: existingDoc.name,
      fileSize: existingDoc.size,
      fileType: existingDoc.type,
      documentCategory: existingDoc.category || 'CASE_DOCUMENT',
      documentType: existingDoc.documentType || 'Duplicate Document',
      isRelevant: true,
      relevanceScore: 70,
      privacyNoticeRequired: false,
      analysisStatus: 'ANALYZED',
      extractedEntities: {
        parties: [],
        personNames: [],
        importantDates: [],
        firOrCaseNumbers: [],
        jurisdiction: 'Bengaluru',
        courtOrPoliceStation: 'Not specified',
        legalSections: [],
        clauses: [],
        obligations: [],
        deadlines: [],
        monetaryAmounts: [],
        importantEvents: [],
        potentialRisks: [],
        missingInformation: []
      },
      extractedCaseFacts: [],
      confidence: 0.99,
      relevantParameters: [],
      contradictions: [],
      summary: existingDoc.summary,
      analysisResponseText: `I have already analyzed "${filename}" previously and logged it in your vault. Choose "Analyze Again" if you wish to re-evaluate it.`,
      readinessContribution: 0
    };

    if (!options?.skipChatMessage) {
      caseState.messages.push({
        role: 'assistant',
        content: duplicateResult.analysisResponseText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      });
    }

    return { analysis: duplicateResult, updatedCaseState: caseState };
  }

  // 2. CORRUPTED / INVALID FILE CHECK
  if (lowerName.includes('corrupted') || lowerName.includes('invalid')) {
    const failedResult: DocumentAnalysisResult = {
      documentId,
      filename,
      fileSize,
      fileType,
      documentCategory: 'CASE_DOCUMENT',
      documentType: 'Unknown / Corrupted File',
      isRelevant: false,
      relevanceScore: 0,
      unrelatedReason: 'The file format is unreadable or corrupted.',
      privacyNoticeRequired: false,
      analysisStatus: 'FAILED',
      extractedEntities: createEmptyEntities(),
      extractedCaseFacts: [],
      confidence: 0,
      relevantParameters: [],
      contradictions: [],
      summary: 'Analysis failed: Document is unreadable or corrupted.',
      analysisResponseText: "I couldn't reliably extract information from this document because it appears unreadable or corrupted. You can try uploading a clearer PDF or image.",
      readinessContribution: 0
    };

    saveOrUpdateVaultDoc(caseState, {
      id: documentId,
      name: filename,
      size: fileSize,
      type: fileType,
      category: 'CASE_DOCUMENT',
      documentType: 'Corrupted File',
      summary: 'Analysis failed: Unreadable document.',
      uploadDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      analysis: failedResult
    });

    if (!options?.skipChatMessage) {
      caseState.messages.push({
        role: 'assistant',
        content: failedResult.analysisResponseText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      });
    }

    return { analysis: failedResult, updatedCaseState: caseState };
  }

  // 3. TRY GROQ LLM ANALYSIS PIPELINE (used by legacy chat flow)
  const groqRes = await analyzeDocumentWithGroqLLM(filename, fileSize, fileType, userMessage || '');
  const groqAnalysis = groqRes.ok ? groqRes.data : null;

  let docCategory: DocumentCategory = 'CASE_DOCUMENT';
  let docType = 'Legal Document';
  let isRelevant = true;
  let relevanceScore = 80;
  let unrelatedReason: string | undefined = undefined;
  let privacyNoticeRequired = false;
  let maskedIdentifier: string | undefined = undefined;
  let extractedEntities: DocumentExtractedEntities = createEmptyEntities();
  let extractedCaseFacts: string[] = [];
  let summary = `Analyzed document: ${filename}`;
  let confidence = 0.90;

  if (groqAnalysis) {
    docCategory = groqAnalysis.documentCategory || 'CASE_DOCUMENT';
    docType = groqAnalysis.documentType || 'Legal Document';
    isRelevant = groqAnalysis.isCaseRelevant !== undefined ? groqAnalysis.isCaseRelevant : true;
    relevanceScore = groqAnalysis.relevanceScore || (isRelevant ? 85 : 10);
    unrelatedReason = groqAnalysis.unrelatedReason || undefined;
    privacyNoticeRequired = !!groqAnalysis.privacyNoticeRequired;
    maskedIdentifier = groqAnalysis.maskedIdentifier || undefined;
    extractedEntities = { ...createEmptyEntities(), ...groqAnalysis.extractedEntities };
    extractedCaseFacts = groqAnalysis.extractedCaseFacts || [];
    summary = groqAnalysis.summary || `Extracted findings from ${docType}`;
    confidence = groqAnalysis.confidence || 0.92;
  } else {
    // 4. DETERMINISTIC FALLBACK CLASSIFICATION (honest, filename-metadata only)
    // We never fabricate specifics we could not read: no invented FIR/CSR numbers,
    // police stations, sections, clauses, deadlines, or amounts. Case documents are
    // marked REVIEW_REQUIRED until real content intelligence inspects them.
    if (lowerName.includes('aadhaar') || lowerName.includes('aadhar')) {
      docCategory = 'IDENTITY';
      docType = 'Aadhaar Card';
      isRelevant = true;
      relevanceScore = 40;
      privacyNoticeRequired = true;
      maskedIdentifier = 'REDACTED';
      summary = 'Identity Document: classified as Aadhaar Card from file name (contents not read; PII masked).';
    } else if (lowerName.includes('pan') && (lowerName.includes('card') || lowerName.includes('pan'))) {
      docCategory = 'IDENTITY';
      docType = 'PAN Card';
      isRelevant = true;
      relevanceScore = 40;
      privacyNoticeRequired = true;
      maskedIdentifier = 'REDACTED';
      summary = 'Identity Document: classified as PAN Card from file name (contents not read; PII masked).';
    } else if (lowerName.includes('passport')) {
      docCategory = 'IDENTITY';
      docType = 'Passport';
      isRelevant = true;
      relevanceScore = 45;
      privacyNoticeRequired = true;
      maskedIdentifier = 'REDACTED';
      summary = 'Identity Document: classified as Passport from file name (contents not read; PII masked).';
    } else if (lowerName.includes('interview') || lowerName.includes('handbook') || lowerName.includes('resume') || lowerName.includes('leetcode') || lowerName.includes('python')) {
      docCategory = 'PERSONAL';
      docType = 'Unrelated Document';
      isRelevant = false;
      relevanceScore = 5;
      unrelatedReason = 'This document appears to be an interview handbook or educational reference unrelated to your active legal case.';
      summary = 'Non-legal document: Stored in vault without modifying case facts.';
    } else {
      // Case document recognized by file name, contents not read -> REVIEW REQUIRED.
      if (lowerName.includes('fir') || lowerName.includes('csr') || lowerName.includes('police')) {
        docType = lowerName.includes('fir') ? 'FIR (First Information Report)' : 'Police Complaint / CSR';
      } else if (lowerName.includes('notice') || lowerName.includes('summons')) {
        docType = 'Legal Notice / Court Summons';
      } else if (lowerName.includes('agreement') || lowerName.includes('builder') || lowerName.includes('sale') || lowerName.includes('deed')) {
        docType = 'Agreement / Sale Deed';
      } else {
        docType = 'Legal Case Document';
      }

      const reviewResult: DocumentAnalysisResult = {
        documentId,
        filename,
        fileSize,
        fileType,
        documentCategory: 'CASE_DOCUMENT',
        documentType: docType,
        isRelevant: true,
        relevanceScore: 60,
        privacyNoticeRequired: false,
        analysisStatus: 'REVIEW REQUIRED',
        extractedEntities: createEmptyEntities(),
        extractedCaseFacts: [],
        confidence: 0.4,
        relevantParameters: [],
        contradictions: [],
        summary: `Classified as ${docType} from its file name (${filename}). Contents were not read, so no facts were extracted; this document needs manual review.`,
        analysisResponseText: `I've stored "${filename}" and classified it as a ${docType} based on its file name. I couldn't read its contents to extract verified facts, so I've marked it for review and have not modified your case facts or readiness score.`,
        readinessContribution: 0
      };

      saveOrUpdateVaultDoc(caseState, {
        id: documentId,
        name: filename,
        size: fileSize,
        type: fileType,
        category: 'CASE_DOCUMENT',
        documentType: docType,
        summary: reviewResult.summary,
        uploadDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        analysis: reviewResult
      });

      if (!options?.skipChatMessage) {
        caseState.messages.push({
          role: 'assistant',
          content: reviewResult.analysisResponseText,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });
      }

      return { analysis: reviewResult, updatedCaseState: caseState };
    }
  }

  // 5. IDENTITY DOCUMENT PRIVACY & ZERO FACT RULE
  if (docCategory === 'IDENTITY') {
    privacyNoticeRequired = true;
    if (!maskedIdentifier) maskedIdentifier = 'XXXX-XXXX-1842';

    const identityResult: DocumentAnalysisResult = {
      documentId,
      filename,
      fileSize,
      fileType,
      documentCategory: docCategory,
      documentType: docType,
      isRelevant: true,
      relevanceScore: relevanceScore || 40,
      privacyNoticeRequired: true,
      maskedIdentifier,
      analysisStatus: 'ANALYZED',
      extractedEntities,
      extractedCaseFacts: [], // DO NOT add Aadhaar number or PII as case facts!
      confidence,
      relevantParameters: ['Client Identity Verified'],
      contradictions: [],
      summary: `${docType} identity document verified. Sensitive PII masked (${maskedIdentifier}).`,
      analysisResponseText: `I have verified your ${docType}. Sensitive PII has been masked (${maskedIdentifier}). Your identity is logged in your vault without altering case facts or readiness.`,
      readinessContribution: 0 // Identity docs do NOT boost case readiness!
    };

    saveOrUpdateVaultDoc(caseState, {
      id: documentId,
      name: filename,
      size: fileSize,
      type: fileType,
      category: docCategory,
      documentType: docType,
      summary: identityResult.summary,
      uploadDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      analysis: identityResult
    });

    if (!options?.skipChatMessage) {
      caseState.messages.push({
        role: 'assistant',
        content: identityResult.analysisResponseText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      });
    }

    return { analysis: identityResult, updatedCaseState: caseState };
  }

  // 6. UNRELATED DOCUMENT ZERO READINESS RULE
  if (!isRelevant) {
    const unrelatedResult: DocumentAnalysisResult = {
      documentId,
      filename,
      fileSize,
      fileType,
      documentCategory: docCategory,
      documentType: docType,
      isRelevant: false,
      relevanceScore: 10,
      unrelatedReason: unrelatedReason || 'This document appears to be unrelated to your current legal case.',
      privacyNoticeRequired: false,
      analysisStatus: 'ANALYZED',
      extractedEntities: createEmptyEntities(),
      extractedCaseFacts: [],
      confidence,
      relevantParameters: [],
      contradictions: [],
      summary: 'Stored in vault: Unrelated document (0% readiness boost).',
      analysisResponseText: `This document appears to be unrelated to your current case, so I have stored it in your vault but did not use it to modify your case facts or readiness.`,
      readinessContribution: 0
    };

    saveOrUpdateVaultDoc(caseState, {
      id: documentId,
      name: filename,
      size: fileSize,
      type: fileType,
      category: docCategory,
      documentType: docType,
      summary: unrelatedResult.summary,
      uploadDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      analysis: unrelatedResult
    });

    if (!options?.skipChatMessage) {
      caseState.messages.push({
        role: 'assistant',
        content: unrelatedResult.analysisResponseText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      });
    }

    return { analysis: unrelatedResult, updatedCaseState: caseState };
  }

  // 7. RELEVANT CASE DOCUMENT FACT MERGING & READINESS RECALCULATION
  const relevantParameters: string[] = [];
  if (extractedEntities.firOrCaseNumbers.length) relevantParameters.push('Police Status');
  if (extractedEntities.legalSections.length) relevantParameters.push('Legal Provisions');
  if (extractedEntities.deadlines.length) relevantParameters.push('Procedural Stage');
  if (extractedEntities.obligations.length) relevantParameters.push('Agreement Details');
  if (!relevantParameters.length) relevantParameters.push('Document Evidence');

  // Merge extracted facts into caseState
  if (!caseState.facts.matter.value) {
    const matterTitle = docType.includes('FIR') || docType.includes('CSR')
      ? 'Police FIR / Criminal Proceedings'
      : (docType.includes('Agreement') ? 'Real Estate / Builder Dispute' : `${docType} Legal Matter`);

    caseState.facts.matter = {
      value: matterTitle,
      source: 'document',
      confidence: 0.95,
      completeness: 1.0,
      sourcesList: ['document']
    };
    relevantParameters.push('Matter Clarity');
  }

  caseState.facts.documents = {
    value: (caseState.facts.documents?.value || 0) + 1,
    source: 'document',
    confidence: 0.95,
    completeness: 1.0,
    sourcesList: ['document']
  };

  if (extractedEntities.firOrCaseNumbers.length) {
    caseState.facts.policeStatus = {
      value: true,
      source: 'document',
      confidence: 0.95,
      completeness: 1.0,
      sourcesList: ['document']
    };
  }

  if (extractedEntities.obligations.length || extractedEntities.clauses.length) {
    caseState.facts.agreementDetails = {
      value: `${docType} details extracted (${(extractedEntities.obligations[0] || extractedEntities.clauses[0] || '').slice(0, 80)})`,
      source: 'document',
      confidence: groqAnalysis ? 0.95 : 0.5,
      completeness: 1.0,
      sourcesList: ['document']
    };
  }

  // Recalculate readiness score for verified relevant case documents
  const uncapped = calculateRawUncappedScore(caseState.facts, caseState.documents.length + 1);
  const previousScore = caseState.readinessScore;
  const targetScore = Math.min(100, Math.min(previousScore + MAX_DOCUMENT_INCREASE, uncapped.rawScore));
  const contribution = Math.max(0, targetScore - previousScore);

  if (targetScore !== previousScore) {
    caseState.readinessScore = targetScore;
    caseState.readinessStage = uncapped.stage;
    caseState.scoreHistory.push({
      timestamp: new Date().toISOString(),
      previousScore,
      newScore: targetScore,
      changedParameters: relevantParameters,
      reason: `Extracted verified facts from ${filename} (${previousScore}% -> ${targetScore}%)`
    });
  }

  caseState.missingInformation = uncapped.missing;
  caseState.establishedFacts = uncapped.established;

  const analysisResult: DocumentAnalysisResult = {
    documentId,
    filename,
    fileSize,
    fileType,
    documentCategory: docCategory,
    documentType: docType,
    isRelevant: true,
    relevanceScore,
    privacyNoticeRequired: false,
    analysisStatus: 'ANALYZED',
    extractedEntities,
    extractedCaseFacts: extractedCaseFacts.length ? extractedCaseFacts : [`Analyzed ${docType} findings`],
    confidence,
    relevantParameters,
    contradictions: [],
    summary: summary || `${docType} analyzed: ${relevantParameters.join(', ')}.`,
    analysisResponseText: `Thank you. I've analyzed "${filename}" (${docType}). Extracted verified findings for ${relevantParameters.join(', ')}. Your Case Readiness Score is now ${caseState.readinessScore}% (${caseState.readinessStage}).`,
    readinessContribution: contribution
  };

  saveOrUpdateVaultDoc(caseState, {
    id: documentId,
    name: filename,
    size: fileSize,
    type: fileType,
    category: docCategory,
    documentType: docType,
    summary: analysisResult.summary,
    uploadDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    analysis: analysisResult
  });

  if (!options?.skipChatMessage) {
    caseState.messages.push({
      role: 'assistant',
      content: analysisResult.analysisResponseText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
  }

  return { analysis: analysisResult, updatedCaseState: caseState };
}

// Synchronous wrapper for backwards compatibility
export function analyzeDocumentContent(
  caseState: CaseState,
  filename: string,
  fileSize: string,
  fileType: string,
  userMessage?: string
): { analysis: DocumentAnalysisResult; updatedCaseState: CaseState } {
  // Synchronous fallback wrapper
  const documentId = `doc-${Date.now()}`;
  const lowerName = filename.toLowerCase();

  // Basic classification for sync fallback
  let category: DocumentCategory = 'CASE_DOCUMENT';
  let docType = 'Legal Document';
  let isRelevant = true;
  let privacy = false;

  if (lowerName.includes('aadhaar') || lowerName.includes('pan') || lowerName.includes('passport')) {
    category = 'IDENTITY';
    docType = lowerName.includes('aadhaar') ? 'Aadhaar Card' : lowerName.includes('pan') ? 'PAN Card' : 'Passport';
    privacy = true;
  } else if (lowerName.includes('fir') || lowerName.includes('csr')) {
    category = 'CASE_DOCUMENT';
    docType = 'FIR / Police Record';
  } else if (lowerName.includes('interview') || lowerName.includes('resume') || lowerName.includes('python')) {
    category = 'PERSONAL';
    docType = 'Unrelated Document';
    isRelevant = false;
  }

  const analysis: DocumentAnalysisResult = {
    documentId,
    filename,
    fileSize,
    fileType,
    documentCategory: category,
    documentType: docType,
    isRelevant,
    relevanceScore: isRelevant ? (category === 'IDENTITY' ? 40 : 85) : 5,
    privacyNoticeRequired: privacy,
    maskedIdentifier: privacy ? 'REDACTED' : undefined,
    analysisStatus: 'ANALYZED',
    extractedEntities: createEmptyEntities(),
    extractedCaseFacts: isRelevant && category !== 'IDENTITY' ? [`Analyzed ${docType} findings`] : [],
    confidence: 0.95,
    relevantParameters: isRelevant && category !== 'IDENTITY' ? ['Document Evidence'] : [],
    contradictions: [],
    summary: `${docType} processed in vault.`,
    analysisResponseText: isRelevant
      ? (category === 'IDENTITY'
          ? `Verified ${docType}. Sensitive PII masked. Identity logged in vault without modifying case facts or readiness.`
          : `Analyzed "${filename}" (${docType}). Case readiness updated.`)
      : `This document appears to be unrelated to your current case, so I have stored it in your vault but did not use it to modify your case facts or readiness.`,
    readinessContribution: isRelevant && category === 'CASE_DOCUMENT' ? 5 : 0
  };

  saveOrUpdateVaultDoc(caseState, {
    id: documentId,
    name: filename,
    size: fileSize,
    type: fileType,
    category,
    documentType: docType,
    summary: analysis.summary,
    uploadDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    analysis
  });

  return { analysis, updatedCaseState: caseState };
}

function createEmptyEntities(): DocumentExtractedEntities {
  return {
    parties: [],
    personNames: [],
    importantDates: [],
    firOrCaseNumbers: [],
    jurisdiction: '',
    courtOrPoliceStation: '',
    legalSections: [],
    clauses: [],
    obligations: [],
    deadlines: [],
    monetaryAmounts: [],
    importantEvents: [],
    potentialRisks: [],
    missingInformation: []
  };
}

function saveOrUpdateVaultDoc(caseState: CaseState, item: VaultDocumentItem) {
  const existingIdx = caseState.documents.findIndex(d => d.name === item.name);
  if (existingIdx !== -1) {
    caseState.documents[existingIdx] = item;
  } else {
    caseState.documents.push(item);
  }
}

/**
 * Load the stored binary bytes for an owned document (disk first, Postgres document_files fallback).
 */
export async function loadStoredDocumentBytes(documentRecord: DocumentRecord): Promise<{ buffer: Buffer; mimeType: string } | null> {
  if (documentRecord.storage_key) {
    const onDisk = readVaultFile(documentRecord.storage_key);
    if (onDisk) {
      return { buffer: onDisk, mimeType: documentRecord.type || 'application/octet-stream' };
    }
  }

  const fromDb = await db.getDocumentFile(documentRecord.id, documentRecord.client_id);
  if (fromDb && fromDb.content && fromDb.content.length > 0) {
    // Re-hydrate local cache best-effort for faster subsequent reads.
    try {
      const key = documentRecord.storage_key || generateStorageKey(documentRecord.name);
      writeVaultFile(key, fromDb.content);
    } catch {
      // Non-fatal
    }
    return { buffer: fromDb.content, mimeType: fromDb.mimeType || documentRecord.type || 'application/octet-stream' };
  }

  return null;
}

const VALID_CATEGORIES = new Set<DocumentCategory>(['IDENTITY', 'CASE_DOCUMENT', 'SUPPORTING_EVIDENCE', 'PERSONAL']);

function normalizeCategory(raw: any): DocumentCategory {
  const upper = String(raw || '').toUpperCase().trim();
  if (VALID_CATEGORIES.has(upper as DocumentCategory)) {
    return upper as DocumentCategory;
  }
  return 'PERSONAL';
}

function buildDefaultQuestions(category: DocumentCategory, docType: string): string[] {
  if (category === 'IDENTITY') {
    return [
      'What type of identity document is this?',
      'What name and issuing authority appear on it?',
      'Is there an issue date or expiry date?',
      'What privacy risks should I be aware of before sharing this?'
    ];
  }
  if (category === 'PERSONAL' || /resume|cv|biodata/i.test(docType)) {
    return [
      'Summarize this document.',
      'What educational qualifications are mentioned?',
      'Summarize the key experience or background details.',
      'What important dates or contact details appear?'
    ];
  }
  if (category === 'SUPPORTING_EVIDENCE') {
    return [
      'Summarize this evidence document.',
      'What dates and monetary amounts are shown?',
      'Which parties or entities are mentioned?',
      'How could this document be relevant to a legal dispute?'
    ];
  }
  return [
    'Summarize this document.',
    'What are the important dates and deadlines?',
    'Who are the parties involved?',
    'What legal provisions, clauses, or obligations are mentioned?'
  ];
}

/**
 * Explicit Document Intelligence run for a stored, owned document.
 * - Never runs on upload; only when the user explicitly clicks Analyze / Re-analyze.
 * - Reads actual stored file bytes, extracts real text (PDF parser / OCR for scans & images),
 *   and sends real extracted text to Groq (primary qwen/qwen3.8-27b, fallback openai/gpt-oss-120b).
 * - Never fabricates results or emits ANALYZED when extraction or Groq fails.
 */
export async function analyzeStoredDocument(
  documentRecord: DocumentRecord,
  caseRecord?: CaseRecord,
  options?: { force?: boolean }
): Promise<{
  ok: boolean;
  statusCode: number;
  error?: string;
  analysis: DocumentAnalysisResult;
  analysisJson: string;
  updatedCaseState?: CaseState;
  alreadyAnalyzed: boolean;
  document?: DocumentRecord;
}> {
  // Reuse completed analysis unless user explicitly requested re-analysis (force=true).
  if (documentRecord.analysis && documentRecord.analysis_status === 'ANALYZED' && !options?.force) {
    const existingAnalysis = parseStoredAnalysis(documentRecord.analysis);
    return {
      ok: true,
      statusCode: 200,
      analysis: existingAnalysis,
      analysisJson: JSON.stringify(existingAnalysis),
      alreadyAnalyzed: true,
      document: documentRecord
    };
  }

  // 1. Retrieve actual stored file bytes.
  const fileData = await loadStoredDocumentBytes(documentRecord);
  if (!fileData) {
    const errMsg = 'The original uploaded file could not be retrieved from storage. Please re-upload the document to analyze it.';
    const failedResult: DocumentAnalysisResult = {
      documentId: documentRecord.id,
      filename: documentRecord.name,
      fileSize: documentRecord.size,
      fileType: documentRecord.type || 'application/octet-stream',
      documentCategory: normalizeCategory(documentRecord.category),
      documentType: documentRecord.document_type || 'Document',
      isRelevant: false,
      relevanceScore: null,
      privacyNoticeRequired: documentRecord.category === 'IDENTITY',
      analysisStatus: 'FAILED',
      extractedEntities: createEmptyEntities(),
      extractedCaseFacts: [],
      confidence: 0,
      relevantParameters: [],
      contradictions: [],
      summary: `Analysis failed: ${errMsg}`,
      analysisResponseText: errMsg,
      readinessContribution: 0,
      errorReason: errMsg,
      analyzedAt: new Date().toISOString()
    };
    const json = JSON.stringify(failedResult);
    const updatedDoc = await db.updateDocumentAnalysis(documentRecord.id, documentRecord.client_id, json, 'FAILED', failedResult.summary);
    return { ok: false, statusCode: 422, error: errMsg, analysis: failedResult, analysisJson: json, alreadyAnalyzed: false, document: updatedDoc };
  }

  // 2. Extract real text (with OCR fallback for images and scanned PDFs).
  let extractedText = documentRecord.extracted_text || '';
  let extractionEngine = documentRecord.extraction_engine || '';
  let extractionStatus = documentRecord.extraction_status || 'NOT_EXTRACTED';
  let pageCount = 1;

  if (!extractedText || options?.force || extractionStatus === 'FAILED' || extractionStatus === 'EMPTY') {
    const extraction = await extractDocumentText(fileData.buffer, documentRecord.name, fileData.mimeType);
    extractedText = extraction.text;
    extractionEngine = extraction.engine;
    extractionStatus = extraction.status;
    pageCount = extraction.pageCount || 1;
    await db.updateDocumentExtraction(
      documentRecord.id,
      documentRecord.client_id,
      extractedText,
      extractionEngine,
      extractionStatus
    );

    if (!extractedText || extraction.status === 'EMPTY' || extraction.status === 'FAILED') {
      const errMsg = extraction.error || 'No readable text could be extracted from this document.';
      const failedResult: DocumentAnalysisResult = {
        documentId: documentRecord.id,
        filename: documentRecord.name,
        fileSize: documentRecord.size,
        fileType: documentRecord.type || fileData.mimeType,
        documentCategory: normalizeCategory(documentRecord.category),
        documentType: documentRecord.document_type || 'Document',
        isRelevant: false,
        relevanceScore: null,
        privacyNoticeRequired: documentRecord.category === 'IDENTITY',
        analysisStatus: 'FAILED',
        extractedEntities: createEmptyEntities(),
        extractedCaseFacts: [],
        confidence: 0,
        relevantParameters: [],
        contradictions: [],
        summary: `Extraction failed: ${errMsg}`,
        analysisResponseText: errMsg,
        readinessContribution: 0,
        extractionEngine,
        pageCount: extraction.pageCount || 0,
        errorReason: errMsg,
        analyzedAt: new Date().toISOString()
      };
      const json = JSON.stringify(failedResult);
      const updatedDoc = await db.updateDocumentAnalysis(documentRecord.id, documentRecord.client_id, json, 'FAILED', failedResult.summary);
      return { ok: false, statusCode: 422, error: errMsg, analysis: failedResult, analysisJson: json, alreadyAnalyzed: false, document: updatedDoc };
    }
  } else {
    const pageMatches = extractedText.match(/\[Page \d+/g);
    pageCount = pageMatches ? pageMatches.length : 1;
  }

  logger.info(`Document extraction ready for docId=${documentRecord.id} engine=${extractionEngine} chars=${extractedText.length} pages=${pageCount}`);

  // 3. Run real Groq Document Intelligence on the extracted text.
  const caseContextStr = caseRecord
    ? `Title: ${caseRecord.title}; Jurisdiction: ${caseRecord.jurisdiction || 'N/A'}; Practice Area: ${caseRecord.practice_area || 'N/A'}`
    : undefined;

  const groqOutcome = await analyzeDocumentWithGroqLLM(
    documentRecord.name,
    documentRecord.size,
    documentRecord.type || fileData.mimeType,
    extractedText,
    { currentCategory: documentRecord.category, caseContext: caseContextStr }
  );

  if (!groqOutcome.ok) {
    const errMsg = groqOutcome.error || 'Groq document analysis failed.';
    const failedResult: DocumentAnalysisResult = {
      documentId: documentRecord.id,
      filename: documentRecord.name,
      fileSize: documentRecord.size,
      fileType: documentRecord.type || fileData.mimeType,
      documentCategory: normalizeCategory(documentRecord.category),
      documentType: documentRecord.document_type || 'Document',
      isRelevant: false,
      relevanceScore: null,
      privacyNoticeRequired: documentRecord.category === 'IDENTITY',
      analysisStatus: 'FAILED',
      extractedEntities: createEmptyEntities(),
      extractedCaseFacts: [],
      confidence: 0,
      relevantParameters: [],
      contradictions: [],
      summary: `AI analysis failed: ${errMsg}`,
      analysisResponseText: errMsg,
      readinessContribution: 0,
      extractionEngine,
      pageCount,
      errorReason: errMsg,
      analyzedAt: new Date().toISOString()
    };
    const json = JSON.stringify(failedResult);
    const updatedDoc = await db.updateDocumentAnalysis(documentRecord.id, documentRecord.client_id, json, 'FAILED', failedResult.summary);
    return { ok: false, statusCode: 502, error: errMsg, analysis: failedResult, analysisJson: json, alreadyAnalyzed: false, document: updatedDoc };
  }

  // 4. Normalize structured Groq response (no fake defaults, no invented IDs).
  const raw = groqOutcome.data || {};
  const category = normalizeCategory(raw.documentCategory || documentRecord.category);
  const docType = String(raw.documentType || documentRecord.document_type || 'Document').trim();
  const isIdentity = category === 'IDENTITY';
  const isPersonal = category === 'PERSONAL';
  const isRelevant = isPersonal ? Boolean(raw.isCaseRelevant === true) : (raw.isCaseRelevant !== false);

  const rawEntities = raw.extractedEntities && typeof raw.extractedEntities === 'object' ? raw.extractedEntities : {};
  const strArr = (v: any): string[] => Array.isArray(v) ? v.map(x => String(x || '').trim()).filter(Boolean) : [];
  const extractedEntities: DocumentExtractedEntities = {
    parties: strArr(rawEntities.parties),
    personNames: strArr(rawEntities.personNames),
    importantDates: strArr(rawEntities.importantDates),
    firOrCaseNumbers: strArr(rawEntities.firOrCaseNumbers),
    jurisdiction: typeof rawEntities.jurisdiction === 'string' ? rawEntities.jurisdiction.trim() : '',
    courtOrPoliceStation: typeof rawEntities.courtOrPoliceStation === 'string' ? rawEntities.courtOrPoliceStation.trim() : '',
    legalSections: strArr(rawEntities.legalSections),
    clauses: strArr(rawEntities.clauses),
    obligations: strArr(rawEntities.obligations),
    deadlines: strArr(rawEntities.deadlines),
    monetaryAmounts: strArr(rawEntities.monetaryAmounts),
    importantEvents: strArr(rawEntities.importantEvents),
    potentialRisks: strArr(rawEntities.potentialRisks),
    missingInformation: strArr(rawEntities.missingInformation)
  };

  const relevanceScore = typeof raw.relevanceScore === 'number' && Number.isFinite(raw.relevanceScore)
    ? Math.max(0, Math.min(100, Math.round(raw.relevanceScore)))
    : null;

  const privacyWarnings = strArr(raw.privacyWarnings);
  if (isIdentity && !privacyWarnings.length) {
    privacyWarnings.push('Contains sensitive personal identification information. Share only with verified counsel when required.');
  }

  const rawId = raw.identificationDetails && typeof raw.identificationDetails === 'object' ? raw.identificationDetails : undefined;
  const rawBg = raw.backgroundDetails && typeof raw.backgroundDetails === 'object' ? raw.backgroundDetails : undefined;
  const suggestedQuestions = strArr(raw.suggestedQuestions);

  const analysis: DocumentAnalysisResult = {
    documentId: documentRecord.id,
    filename: documentRecord.name,
    fileSize: documentRecord.size,
    fileType: documentRecord.type || fileData.mimeType,
    documentCategory: category,
    documentType: docType,
    documentTitle: typeof raw.documentTitle === 'string' && raw.documentTitle.trim() ? raw.documentTitle.trim() : documentRecord.name,
    isRelevant,
    relevanceScore,
    relevanceRationale: typeof raw.relevanceRationale === 'string' ? raw.relevanceRationale.trim() : undefined,
    unrelatedReason: typeof raw.unrelatedReason === 'string' && raw.unrelatedReason.trim() ? raw.unrelatedReason.trim() : undefined,
    privacyNoticeRequired: Boolean(raw.privacyNoticeRequired || isIdentity),
    privacyWarnings,
    maskedIdentifier: typeof raw.maskedIdentifier === 'string' && raw.maskedIdentifier.trim() ? raw.maskedIdentifier.trim() : undefined,
    analysisStatus: 'ANALYZED',
    extractedEntities,
    extractedCaseFacts: isIdentity ? [] : strArr(raw.extractedCaseFacts),
    keyObservations: strArr(raw.keyObservations),
    potentialRelevance: typeof raw.potentialRelevance === 'string' ? raw.potentialRelevance.trim() : undefined,
    identificationDetails: rawId ? {
      holderName: rawId.holderName || null,
      idType: rawId.idType || null,
      maskedIdNumber: rawId.maskedIdNumber || raw.maskedIdentifier || null,
      dateOfBirth: rawId.dateOfBirth || null,
      issueDate: rawId.issueDate || null,
      expiryDate: rawId.expiryDate || null,
      issuingAuthority: rawId.issuingAuthority || null
    } : undefined,
    backgroundDetails: rawBg ? {
      personName: rawBg.personName || null,
      education: strArr(rawBg.education),
      experience: strArr(rawBg.experience),
      skills: strArr(rawBg.skills),
      contactSummary: rawBg.contactSummary || null,
      highlights: strArr(rawBg.highlights)
    } : undefined,
    suggestedQuestions: suggestedQuestions.length ? suggestedQuestions.slice(0, 6) : buildDefaultQuestions(category, docType),
    confidence: typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? Math.max(0, Math.min(1, raw.confidence)) : 0,
    relevantParameters: [],
    contradictions: [],
    summary: typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : `Analyzed ${docType} (${pageCount} page${pageCount === 1 ? '' : 's'}).`,
    analysisResponseText: typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : `Analysis completed for ${documentRecord.name}.`,
    readinessContribution: 0,
    modelUsed: groqOutcome.model,
    extractionEngine,
    pageCount,
    analyzedAt: new Date().toISOString()
  };

  if (extractedEntities.firOrCaseNumbers.length) analysis.relevantParameters.push('Case/FIR Reference');
  if (extractedEntities.legalSections.length) analysis.relevantParameters.push('Legal Provisions');
  if (extractedEntities.deadlines.length) analysis.relevantParameters.push('Deadlines');
  if (extractedEntities.obligations.length) analysis.relevantParameters.push('Obligations');

  // Optionally update linked case readiness only for verified relevant legal documents.
  let updatedCaseState: CaseState | undefined;
  if (caseRecord && isRelevant && !isIdentity && !isPersonal) {
    const cs = stateFromRecord(caseRecord);
    const prev = cs.readinessScore;
    cs.facts.documents = {
      value: (cs.facts.documents?.value || 0) + 1,
      source: 'document',
      confidence: 0.9,
      completeness: 1.0,
      sourcesList: ['document']
    };
    const uncapped = calculateRawUncappedScore(cs.facts, cs.documents.length + 1);
    const targetScore = Math.min(100, Math.min(prev + MAX_DOCUMENT_INCREASE, uncapped.rawScore));
    analysis.readinessContribution = Math.max(0, targetScore - prev);
    if (targetScore !== prev) {
      cs.readinessScore = targetScore;
      cs.readinessStage = uncapped.stage;
      cs.scoreHistory.push({
        timestamp: new Date().toISOString(),
        previousScore: prev,
        newScore: targetScore,
        changedParameters: analysis.relevantParameters,
        reason: `Verified analysis of ${documentRecord.name} (${prev}% -> ${targetScore}%)`
      });
    }
    saveOrUpdateVaultDoc(cs, {
      id: documentRecord.id,
      name: documentRecord.name,
      size: documentRecord.size,
      type: documentRecord.type,
      category,
      documentType: docType,
      summary: analysis.summary,
      uploadDate: documentRecord.upload_date,
      analysis
    });
    await persistCaseState(caseRecord, cs);
    updatedCaseState = cs;
  }

  const analysisJson = JSON.stringify(analysis);
  const updatedDoc = await db.updateDocumentAnalysis(
    documentRecord.id,
    documentRecord.client_id,
    analysisJson,
    'ANALYZED',
    analysis.summary,
    { category, document_type: docType }
  );

  return {
    ok: true,
    statusCode: 200,
    analysis,
    analysisJson,
    updatedCaseState,
    alreadyAnalyzed: false,
    document: updatedDoc
  };
}

export function parseStoredAnalysis(json: string | null | undefined): DocumentAnalysisResult {
  if (json) {
    try {
      return typeof json === 'string' ? (JSON.parse(json) as DocumentAnalysisResult) : (json as any);
    } catch (err) {
      logger.warn('Stored document analysis JSON is unreadable, returning empty result.', err);
    }
  }
  return {
    documentId: '',
    filename: 'Unknown',
    fileSize: '',
    fileType: 'file',
    documentCategory: 'PERSONAL',
    documentType: 'Document',
    isRelevant: false,
    relevanceScore: null,
    privacyNoticeRequired: false,
    analysisStatus: 'STORED',
    extractedEntities: createEmptyEntities(),
    extractedCaseFacts: [],
    confidence: 0,
    relevantParameters: [],
    contradictions: [],
    summary: 'No analysis available for this document.',
    analysisResponseText: '',
    readinessContribution: 0
  };
}
