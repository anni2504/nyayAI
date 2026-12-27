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

  try {
    return await completions(model, jsonMessages, apiKey, temperature, maxTokens);
  } catch (err: any) {
    if (model === FALLBACK_MODEL) {
      logger.error(`Groq API call error (${model}): ${err.message}`);
      throw new Error(`Failed to retrieve clean response from Groq API: ${err.message}`);
    }
    logger.warn(`Groq primary model ${model} failed (${err.message}), trying fallback ${FALLBACK_MODEL}`);
  }

  try {
    const fallbackReply = await completions(FALLBACK_MODEL, jsonMessages, apiKey, temperature, Math.max(maxTokens, 1536));
    logger.info(`Groq response received successfully via fallback model ${FALLBACK_MODEL}`);
    return fallbackReply;
  } catch (err: any) {
    logger.error(`Groq API call error: ${err.message}`);
  }

  throw new Error('Failed to retrieve clean response from Groq API');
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
 * Executes structured Groq Document Intelligence extraction.
 * Returns raw extracted JSON object or null if API key is missing or call fails.
 */
export async function analyzeDocumentWithGroqLLM(
  filename: string,
  fileSize: string,
  fileType: string,
  sampleText?: string
): Promise<any | null> {
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || DEFAULT_MODEL;

  if (!apiKey) {
    logger.warn('GROQ_API_KEY not configured. Falling back to deterministic document classification.');
    return null;
  }

  const prompt = `You are the NYAYAI Document Intelligence LLM engine. Analyze this uploaded file metadata and text snippet under Indian Law:
Filename: "${filename}"
File Size: "${fileSize}"
MIME Type: "${fileType}"
Sample Text Content: "${sampleText || filename}"

Return ONLY a valid JSON object matching this exact schema:
{
  "documentCategory": "IDENTITY" | "CASE_DOCUMENT" | "SUPPORTING_EVIDENCE" | "PERSONAL",
  "documentType": "Aadhaar Card | PAN Card | Passport | FIR | CSR / Police Complaint | Legal Notice | Court Order | Builder Agreement | Property Document | Medical Records | Unrelated Document",
  "isCaseRelevant": boolean,
  "relevanceScore": number (0 to 100),
  "unrelatedReason": string or null,
  "privacyNoticeRequired": boolean (true for Aadhaar, PAN, Passport),
  "maskedIdentifier": string or null (e.g., "XXXX-XXXX-1842"),
  "summary": "Executive summary of document findings",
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
  "confidence": number (0.0 to 1.0)
}

RULES:
1. Aadhaar, PAN, Passport MUST be categorized as "IDENTITY". Set privacyNoticeRequired=true. Do NOT treat Aadhaar number as a legal case fact.
2. If the document is an interview handbook, resume, random cheat sheet, or unrelated code/book, set isCaseRelevant=false and documentType="Unrelated Document".
3. Only extract real legal facts if isCaseRelevant is true.`;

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
          { role: 'system', content: 'You extract structured JSON for document intelligence. Output ONLY pure valid JSON.' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.0,
        max_tokens: 1536,
        response_format: { type: 'json_object' }
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      logger.warn(`Groq document analysis failed (${m}): ${res.status} ${errText}`);
      return null;
    }

    const data = await res.json();
    const rawText = data.choices?.[0]?.message?.content || '';
    const parsed = parseJsonObjectFromText(rawText);
    if (!parsed) {
      logger.warn(`Groq document analysis returned non-JSON content for ${filename}`);
      return null;
    }
    logger.info(`Groq document intelligence extraction succeeded for ${filename}`);
    return parsed;
  };

  try {
    const parsed = await attempt(model);
    if (parsed) return parsed;
  } catch (err: any) {
    logger.warn(`Groq document analysis call failed (${model}): ${err.message}.`);
  }

  if (model !== FALLBACK_MODEL) {
    try {
      const parsed = await attempt(FALLBACK_MODEL);
      if (parsed) return parsed;
    } catch (err: any) {
      logger.warn(`Groq document analysis fallback failed (${FALLBACK_MODEL}): ${err.message}.`);
    }
  }

  logger.warn(`Falling back to deterministic document engine for ${filename}.`);
  return null;
}
