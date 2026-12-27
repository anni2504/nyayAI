import dotenv from 'dotenv';
import { logger } from '../utils/logger.js';

dotenv.config();

export interface GroqChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const REAL_LEAKAGE_PATTERNS = [
  /the user has confirmed/i,
  /discovery status is/i,
  /according to the (strict )?conversational rules/i,
  /according to the prompt/i,
  /check constraints/i,
  /output matches/i,
  /self-correction/i,
  /final output generation/i,
  /system prompt/i,
  /accumulated case context/i,
  /instructions for assistant/i
];

/**
 * Validates and sanitizes LLM response string. Returns clean text or throws error if prompt leakage is detected.
 */
export function sanitizeLLMResponse(rawText: string): string {
  if (!rawText) return '';

  let text = rawText.trim();

  // Strip model reasoning blocks (<think>...</think> / <|thinking|>).
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, ' ');
  text = text.replace(/<\|?thinking\|?>[\s\S]*?<\/\|?thinking\|?>/gi, ' ');

  // Strip markdown code fences if present
  if (text.includes('```')) {
    text = text.replace(/```(?:json)?\s*([\s\S]*?)\s*```/gi, '$1').trim();
  }

  // Try parsing JSON if structured JSON output was returned
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed.reply && typeof parsed.reply === 'string') {
        text = parsed.reply;
      }
    } catch {
      // Not JSON, continue with string sanitization
    }
  }

  // Check for leakage patterns
  for (const pattern of REAL_LEAKAGE_PATTERNS) {
    if (pattern.test(text)) {
      logger.warn(`Prompt leakage detected in LLM response matching pattern: ${pattern}. Discarding response.`);
      throw new Error('Prompt leakage detected in LLM output.');
    }
  }

  // Strip residual JSON wrappers or quotes
  text = text.replace(/^[{"'\s]+reply[":\s]+/, '').replace(/[}"'\s]+$/, '').trim();

  return text;
}

const DEFAULT_MODEL = 'qwen/qwen3.8-27b';
const FALLBACK_MODEL = 'openai/gpt-oss-120b';
const SECONDARY_FALLBACK_MODEL = 'openai/gpt-oss-20b';

function getModelCandidates(primary: string): string[] {
  return Array.from(new Set([primary, FALLBACK_MODEL, SECONDARY_FALLBACK_MODEL]));
}

function stripThinkingAndFences(rawText: string): string {
  return rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<\|?thinking\|?>[\s\S]*?<\/\|?thinking\|?>/gi, ' ')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();
}

function parseJsonObjectFromText(rawText: string): any | null {
  const cleanJson = stripThinkingAndFences(rawText);
  const start = cleanJson.indexOf('{');
  const end = cleanJson.lastIndexOf('}');
  if (start === -1 || end < start) return null;
  return JSON.parse(cleanJson.slice(start, end + 1));
}

async function completions(
  model: string,
  messages: GroqChatMessage[],
  apiKey: string,
  temperature: number,
  maxTokens: number
): Promise<string> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq API ${model} failed: ${res.status} ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const rawContent = data.choices?.[0]?.message?.content || '';
  return sanitizeLLMResponse(rawContent);
}

export async function callGroqAPI(
  messages: GroqChatMessage[],
  temperature = 0.1,
  maxTokens = 900
): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || DEFAULT_MODEL;

  if (!apiKey) {
    logger.warn('GROQ_API_KEY not configured in server environment');
    throw new Error('Server GROQ_API_KEY missing');
  }

  logger.info(`Groq request started with model=${model}`);

  // Enforce system JSON instructions
  const jsonMessages: GroqChatMessage[] = [
    {
      role: 'system',
      content: `Return ONLY a valid JSON object: {"reply": "your concise user-facing legal copilot answer"}. DO NOT output any thinking, rules, notes, or markdown formatting.`
    },
    ...messages
  ];

  const candidates = getModelCandidates(model);
  let lastError = '';
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const tokens = candidate === model ? maxTokens : Math.max(maxTokens, 1536);
      const reply = await completions(candidate, jsonMessages, apiKey, temperature, tokens);
      if (i > 0) {
        logger.info(`Groq response received successfully via fallback model ${candidate}`);
      }
      return reply;
    } catch (err: any) {
      lastError = err.message;
      if (i < candidates.length - 1) {
        logger.warn(`Groq model ${candidate} failed (${err.message}), trying fallback ${candidates[i + 1]}`);
      } else {
        logger.error(`Groq API call error (${candidate}): ${err.message}`);
      }
    }
  }

  throw new Error(`Failed to retrieve clean response from Groq API: ${lastError}`);
}

/**
 * Calls Groq asking it to return a pure JSON object (not wrapped in the
 * reply-string contract). Used for structured fact extraction. On any failure
 * (missing key, network error, non-JSON output) it returns null so the caller
 * can fall back to deterministic extraction. Never throws.
 */
export async function callGroqStructuredJSON(
  prompt: string,
  temperature = 0.0,
  maxTokens = 1536
): Promise<any | null> {
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || DEFAULT_MODEL;

  if (!apiKey) {
    logger.warn('GROQ_API_KEY not configured. Skipping structured extraction.');
    return null;
  }

  const attempt = async (m: string) => {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: m,
        messages: [
          { role: 'system', content: 'You extract structured JSON. Output ONLY a single valid JSON object. No markdown, no code fences, no commentary.' },
          { role: 'user', content: prompt }
        ],
        temperature,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' }
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      logger.warn(`Groq structured extraction failed (${m}): ${res.status} ${errText}`);
      return null;
    }

    const data = await res.json();
    const finishReason = data.choices?.[0]?.finish_reason;
    const rawText: string = data.choices?.[0]?.message?.content || '';
    if (finishReason === 'length') {
      logger.warn(`Groq structured extraction truncated (${m}) at max_tokens=${maxTokens}`);
    }
    const parsed = parseJsonObjectFromText(rawText);
    if (!parsed) {
      logger.warn('Groq structured extraction returned non-JSON content');
      return null;
    }
    return parsed;
  };

  try {
    const parsed = await attempt(model);
    if (parsed) return parsed;
  } catch (err: any) {
    logger.warn(`Groq primary model structured extraction failed: ${err.message}`);
  }

  if (model !== FALLBACK_MODEL) {
    try {
      const parsed = await attempt(FALLBACK_MODEL);
      if (parsed) return parsed;
    } catch (err: any) {
      logger.warn(`Groq fallback model structured extraction failed: ${err.message}`);
    }
  }

  return null;
}

/**
 * Executes structured Groq Document Intelligence extraction on ACTUAL extracted
 * document text. Returns `{ ok: true, data, model }` on success or
 * `{ ok: false, error }` on failure — never silently substitutes fake values.
 */
export async function analyzeDocumentWithGroqLLM(
  filename: string,
  fileSize: string,
  fileType: string,
  extractedText: string,
  options?: { currentCategory?: string; caseContext?: string }
): Promise<{ ok: true; data: any; model: string } | { ok: false; error: string }> {
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || DEFAULT_MODEL;

  if (!apiKey) {
    logger.warn('GROQ_API_KEY not configured for document intelligence.');
    return { ok: false, error: 'Groq API key is not configured on the server.' };
  }

  const trimmed = (extractedText || '').trim();
  if (!trimmed || trimmed.replace(/\s+/g, '').length < 5) {
    return { ok: false, error: 'No readable text could be extracted from this document.' };
  }

  // Keep prompt compact and representative even for very large documents (head + tail).
  const maxExcerpt = 9000;
  const textForPrompt = trimmed.length <= maxExcerpt
    ? trimmed
    : `${trimmed.slice(0, 6200)}\n\n[...middle section omitted for length; ${trimmed.length - maxExcerpt} chars...]\n\n${trimmed.slice(-2600)}`;

  const prompt = `You are the NYAYAI Document Intelligence Engine. Analyze the ACTUAL extracted text of this uploaded document under Indian law and general document understanding.

METADATA:
- Filename: "${filename}"
- File Size: "${fileSize}"
- MIME Type: "${fileType}"
${options?.currentCategory ? `- User-selected category hint: "${options.currentCategory}"` : ''}
${options?.caseContext ? `- Active Case Context: ${options.caseContext}` : ''}

ACTUAL EXTRACTED DOCUMENT TEXT:
"""
${textForPrompt}
"""

STRICT ANTI-HALLUCINATION RULES:
1. Base EVERY field STRICTLY on the extracted document text above. NEVER invent names, dates, FIR/case numbers, court names, sections, amounts, ID numbers, or clauses that do not appear in the text.
2. If a field is not present in the text, return [] for arrays, "" for strings, or null for nullable fields.
3. CATEGORY CLASSIFICATION (CRITICAL):
   - "IDENTITY": Aadhaar Card, PAN Card, Passport, Voter ID, Driving License, KYC/ID proof. Set privacyNoticeRequired=true and mask any ID numbers (e.g., show only last 4 chars like "XXXX-XXXX-1234" if visible, otherwise null — NEVER invent an ID number).
   - "PERSONAL": Resume/CV, biodata, educational certificate/marksheet, degree, offer letter, payslip, interview handbook, personal letter, unrelated reference document. A resume or educational PDF MUST be "PERSONAL" with isCaseRelevant=false, NEVER "CASE_DOCUMENT".
   - "CASE_DOCUMENT": FIR, CSR/police complaint, legal notice, summons, court order, judgment, plaint, petition, writ, appeal, affidavit, contract, sale deed, builder agreement, lease agreement, legal notice reply.
   - "SUPPORTING_EVIDENCE": Payment receipt, invoice, bank statement, transaction proof, WhatsApp/email screenshot, medical report/bill, prescription, photograph of damage, inspection report.
4. RELEVANCE SCORE (0-100 or null):
   - Only assign a score based on this explicit rubric:
     * 80-100: Primary legal pleading/order/notice/FIR/contract directly establishing legal claims or obligations.
     * 50-79: Supporting evidence or financial/medical/correspondence record useful for corroborating facts.
     * 20-49: Identity/KYC document (verifies identity, does not prove case facts by itself).
     * 0-19: Personal/background/unrelated document (e.g., resume, handbook) with no direct legal dispute content.
   - Explain the score in "relevanceRationale" in one sentence.
5. Do NOT reveal internal reasoning or chain-of-thought.

Return ONLY a single valid JSON object matching this schema:
{
  "documentCategory": "IDENTITY" | "CASE_DOCUMENT" | "SUPPORTING_EVIDENCE" | "PERSONAL",
  "documentType": "specific accurate type, e.g., Resume / CV | Legal Notice | FIR | Aadhaar Card | PAN Card | Bank Statement | Builder Agreement | Court Order | Payment Receipt | Medical Report | Unrelated Document",
  "documentTitle": "descriptive title from the document content or filename",
  "isCaseRelevant": boolean,
  "relevanceScore": number,
  "relevanceRationale": "one-sentence rubric explanation grounded in content",
  "unrelatedReason": string or null,
  "privacyNoticeRequired": boolean,
  "privacyWarnings": string[],
  "maskedIdentifier": string or null,
  "summary": "concise factual 2-4 sentence summary strictly from the document text",
  "extractedEntities": {
    "parties": string[],
    "personNames": string[],
    "importantDates": string[],
    "firOrCaseNumbers": string[],
    "jurisdiction": string,
    "courtOrPoliceStation": string,
    "legalSections": string[],
    "clauses": string[],
    "obligations": string[],
    "deadlines": string[],
    "monetaryAmounts": string[],
    "importantEvents": string[],
    "potentialRisks": string[],
    "missingInformation": string[]
  },
  "extractedCaseFacts": string[],
  "keyObservations": string[],
  "potentialRelevance": "concise statement of how this document relates (or does not relate) to a legal case",
  "identificationDetails": {
    "holderName": string or null,
    "idType": string or null,
    "maskedIdNumber": string or null,
    "dateOfBirth": string or null,
    "issueDate": string or null,
    "expiryDate": string or null,
    "issuingAuthority": string or null
  },
  "backgroundDetails": {
    "personName": string or null,
    "education": string[],
    "experience": string[],
    "skills": string[],
    "contactSummary": string or null,
    "highlights": string[]
  },
  "suggestedQuestions": ["4 to 6 concise, document-specific questions the user can ask about this exact document"],
  "confidence": number
}`;

  const attempt = async (m: string): Promise<{ ok: true; data: any; model: string } | { ok: false; error: string }> => {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: m,
        messages: [
          { role: 'system', content: 'You are a strict document intelligence JSON extractor. Output ONLY pure valid JSON grounded solely in the supplied document text.' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.0,
        max_tokens: m === model ? 950 : 2400,
        response_format: { type: 'json_object' }
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      logger.warn(`Groq document analysis failed (${m}): ${res.status} ${errText.slice(0, 300)}`);
      return { ok: false, error: `Groq API (${m}) returned ${res.status}: ${errText.slice(0, 180)}` };
    }

    const data = await res.json();
    const finishReason = data.choices?.[0]?.finish_reason;
    const rawText = data.choices?.[0]?.message?.content || '';
    if (finishReason === 'length') {
      logger.warn(`Groq document analysis truncated (${m}) — retrying fallback.`);
      return { ok: false, error: `Groq API (${m}) response was truncated before completing JSON.` };
    }

    let parsed: any = null;
    try {
      parsed = parseJsonObjectFromText(rawText);
    } catch (parseErr: any) {
      return { ok: false, error: `Groq API (${m}) returned invalid JSON: ${parseErr.message}` };
    }
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: `Groq API (${m}) returned non-JSON content.` };
    }
    logger.info(`Groq document intelligence extraction succeeded via ${m} for ${filename} (textChars=${trimmed.length})`);
    return { ok: true, data: parsed, model: m };
  };

  const candidates = getModelCandidates(model);
  let lastError = 'Groq document analysis failed.';
  for (const candidate of candidates) {
    try {
      const outcome = await attempt(candidate);
      if (outcome.ok) return outcome;
      lastError = outcome.error;
    } catch (err: any) {
      lastError = err.message;
      logger.warn(`Groq document analysis call failed (${candidate}): ${err.message}`);
    }
  }

  return { ok: false, error: lastError };
}

/**
 * Answers a user's question grounded strictly in the selected document's
 * extracted text chunks and saved analysis summary, reusing the shared
 * callGroqAPI (primary qwen/qwen3.8-27b + fallback openai/gpt-oss-120b).
 */
export async function answerDocumentQuestionWithGroq(params: {
  filename: string;
  documentType?: string;
  category?: string;
  analysisSummary?: string;
  documentContext: string;
  citedPages: string[];
  question: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<{ answer: string; model: string }> {
  const modelUsed = process.env.GROQ_MODEL || DEFAULT_MODEL;
  const systemPrompt = `You are NYAYAI, answering a client's question STRICTLY about their uploaded document "${params.filename}" (${params.documentType || 'Document'}, category: ${params.category || 'UNSPECIFIED'}).

STRICT GROUNDING RULES:
1. Answer ONLY from the "DOCUMENT CONTENT" and "SAVED ANALYSIS SUMMARY" below.
2. NEVER invent facts, dates, qualifications, clauses, names, case numbers, or legal details not present in the document.
3. Reference page markers (e.g., [Page 1], [Page 2]) or sections whenever the information comes from a specific page.
4. If the answer is NOT present in the uploaded document, reply honestly: "I couldn't identify this information in the uploaded document."
5. Keep the answer clear, accurate, well-structured, and concise. Avoid internal reasoning or markdown code fences.`;

  const contextMessage = [
    params.analysisSummary ? `SAVED ANALYSIS SUMMARY:\n${params.analysisSummary}\n` : '',
    `DOCUMENT CONTENT (${params.citedPages.length ? `sections: ${params.citedPages.join(', ')}` : 'extracted text'}):\n"""\n${params.documentContext}\n"""`,
    `\nUSER QUESTION:\n${params.question}`
  ].filter(Boolean).join('\n');

  const recentHistory: GroqChatMessage[] = params.history
    .slice(-6)
    .map(m => ({ role: m.role, content: m.content.slice(0, 800) }));

  const answer = await callGroqAPI(
    [
      { role: 'system', content: systemPrompt },
      ...recentHistory,
      { role: 'user', content: contextMessage }
    ],
    0.1,
    900
  );

  return { answer, model: modelUsed };
}
