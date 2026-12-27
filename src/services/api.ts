function getApiBaseUrl(): string {
  const envUrl = import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL;

  // 1. Use non-localhost explicit env variable if provided
  if (envUrl && !envUrl.includes('localhost') && !envUrl.includes('127.0.0.1')) {
    return envUrl;
  }

  // 2. Production browser runtime check: any deployed domain (e.g., vercel.app) must use Render API
  if (typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return 'https://nyayai-q4bc.onrender.com/api/v1';
  }

  // 3. Vite production build check: default to Render API for production bundles
  if (import.meta.env.PROD) {
    return 'https://nyayai-q4bc.onrender.com/api/v1';
  }

  // 4. Local development fallback
  return 'http://localhost:5001/api/v1';
}

export const API_BASE_URL = getApiBaseUrl();

export const TOKEN_KEY = 'nyayai_auth_token';

// Registered by AuthProvider; invoked when any protected API call returns 401,
// so an expired/revoked session is cleared and the user is prompted to re-auth.
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function handleUnauthorized(): void {
  setStoredToken(null);
  if (unauthorizedHandler) {
    unauthorizedHandler();
  }
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY) || localStorage.getItem('nyayai_token');
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem('nyayai_token', token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem('nyayai_token');
  }
}

function getAuthHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const token = getStoredToken();
  const authHeaders: Record<string, string> = { ...headers };
  if (token) {
    authHeaders['Authorization'] = `Bearer ${token}`;
  }
  return authHeaders;
}

/**
 * Authenticated request helper for protected endpoints.
 * On HTTP 401 it clears the stored session and notifies the auth provider so the
 * user is signed out everywhere instead of hitting repeated auth failures.
 */
export async function authedRequest<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (res.status === 401) {
    handleUnauthorized();
    throw new Error('Your session has expired. Please sign in again.');
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => ({ message: 'API error' }));
    throw new Error(errData.message || `Server error ${res.status}`);
  }
  return await res.json();
}

export interface AuthUserResponse {
  id: string;
  name: string;
  email: string;
  role: 'CLIENT' | 'ADVOCATE';
  avatar?: string;
  title?: string;
  barNumber?: string;
  phone?: string;
  preferredLanguage?: string;
  privacyConsent?: boolean;
}

export interface AuthApiResponse {
  token: string;
  user: AuthUserResponse;
}

// AUTH API ENDPOINTS
export async function loginApi(credentials: { email: string; password: string }): Promise<AuthApiResponse> {
  const targetUrl = `${API_BASE_URL}/auth/login`;
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials)
    });

    const data = await res.json().catch(() => ({ message: `Server returned non-JSON response (HTTP ${res.status} ${res.statusText})` }));
    if (!res.ok) {
      throw new Error(data.message || `Authentication failed (HTTP ${res.status} ${res.statusText}).`);
    }

    return data;
  } catch (err: any) {
    console.error(`[NYAYAI Auth Error] POST ${targetUrl} failed:`, err);
    if (err.name === 'TypeError' && (err.message === 'Failed to fetch' || err.message === 'Load failed')) {
      throw new Error(`Unable to connect to authentication server at [${targetUrl}]. Please check network connectivity.`);
    }
    throw err;
  }
}

export async function registerApi(userData: {
  name: string;
  email: string;
  password: string;
  role: 'CLIENT' | 'ADVOCATE';
  title?: string;
  barNumber?: string;
}): Promise<AuthApiResponse> {
  const targetUrl = `${API_BASE_URL}/auth/register`;
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData)
    });

    const data = await res.json().catch(() => ({ message: `Server returned non-JSON response (HTTP ${res.status} ${res.statusText})` }));
    if (!res.ok) {
      throw new Error(data.message || `Registration failed (HTTP ${res.status} ${res.statusText}).`);
    }

    return data;
  } catch (err: any) {
    console.error(`[NYAYAI Auth Error] POST ${targetUrl} failed:`, err);
    if (err.name === 'TypeError' && (err.message === 'Failed to fetch' || err.message === 'Load failed')) {
      throw new Error(`Unable to connect to registration server at [${targetUrl}]. Please check network connectivity.`);
    }
    throw err;
  }
}

export async function getMeApi(token?: string): Promise<{ user: AuthUserResponse }> {
  const authToken = token || getStoredToken();
  if (!authToken) {
    throw new Error('No authentication token found.');
  }

  const targetUrl = `${API_BASE_URL}/auth/me`;
  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${authToken}`
      }
    });

    const data = await res.json().catch(() => ({ message: `Server returned non-JSON response (HTTP ${res.status} ${res.statusText})` }));
    if (!res.ok) {
      throw new Error(data.message || `Session verification failed (HTTP ${res.status}).`);
    }

    return data;
  } catch (err: any) {
    console.error(`[NYAYAI Auth Error] GET ${targetUrl} failed:`, err);
    throw err;
  }
}

export async function logoutApi(): Promise<void> {
  const token = getStoredToken();
  if (token) {
    await fetch(`${API_BASE_URL}/auth/logout`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' })
    }).catch(() => {});
  }
  setStoredToken(null);
}

// PROTECTED CORE API ENDPOINTS
export interface ChatResponsePayload {
  reply: string;
  caseId: string;
  caseUnderstanding: Array<{ key: string; label: string; value: string; status: 'verified' | 'pending' | 'missing' }>;
  collectedFacts: any;
  establishedFacts: Array<{ label: string; value: string; source: string }>;
  practiceArea: string;
  jurisdiction: string;
  proceduralStage: string;
  caseReadinessScore: number;
  readinessStage: string;
  scoreHistory: any[];
  discoveryStatus: 'NEEDS_INFORMATION' | 'READY_FOR_RECOMMENDATION';
  missingInformation: string[];
  recommendationData: any[];
  quickResponses: string[];
  legalAuthorities: string[];
  documents: any[];
  analysis?: any;
}

export async function sendClientChatMessage(
  caseId: string,
  message: string,
  attachment?: { name: string; size: string; type: string }
): Promise<ChatResponsePayload> {
  return authedRequest<ChatResponsePayload>(`${API_BASE_URL}/ai/chat`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ caseId, message, attachment })
  });
}

export async function uploadClientDocument(
  caseId: string,
  file: { name: string; size: string; type: string },
  userMessage?: string,
  options?: { skipChatMessage?: boolean; forceReanalyze?: boolean }
): Promise<ChatResponsePayload> {
  return authedRequest<ChatResponsePayload>(`${API_BASE_URL}/documents/upload`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      caseId,
      filename: file.name,
      fileSize: file.size,
      fileType: file.type,
      userMessage,
      skipChatMessage: options?.skipChatMessage,
      forceReanalyze: options?.forceReanalyze
    })
  });
}

export interface AdvocateLegalDraftData {
  tool: 'drafting';
  documentType: string;
  matterSummary: string;
  relevantFacts: string[];
  applicableLegalProvisions: string[];
  argumentsGrounds: string[];
  reliefPrayer: string[];
  draftLanguage: string;
  importantConsiderations: string[];
  disclaimer: string;
  retrievedEvidence?: Array<{
    title: string;
    court?: string;
    section?: string;
    text: string;
    similarity?: number;
  }>;
}

export interface AdvocateTimelineEvent {
  date: string;
  title: string;
  description: string;
  isUncertain?: boolean;
  uncertaintyNote?: string;
  sourceQuote?: string;
}

export interface AdvocateTimelineData {
  tool: 'timeline';
  matterTitle?: string;
  events: AdvocateTimelineEvent[];
  summary: string;
  uncertainties: string[];
  disclaimer: string;
  formattedText?: string;
}

export interface AdvocateFactItem {
  fact: string;
  category: string;
  confidence: 'HIGH' | 'MEDIUM' | 'INFERRED';
  status: 'CONFIRMED' | 'INFERRED' | 'REQUIRES_REVIEW';
}

export interface AdvocateObligationItem {
  party: string;
  obligation: string;
  deadline?: string;
  source?: string;
  status: 'CONFIRMED' | 'INFERRED' | 'REQUIRES_REVIEW';
}

export interface AdvocateRiskItem {
  issue: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  category: string;
  impact: string;
}

export interface AdvocateExtractionData {
  tool: 'extraction';
  confirmedFacts: AdvocateFactItem[];
  inferredObligations: AdvocateObligationItem[];
  risksAndIssues: AdvocateRiskItem[];
  missingInformation: string[];
  disclaimer: string;
  formattedText?: string;
}

export interface AdvocatePrecedentData {
  tool: 'research';
  query: string;
  analysis: string;
  evidence: LegalEvidence[];
  insufficient: boolean;
  totalFound: number;
  disclaimer: string;
  formattedText?: string;
}

export interface AdvocateAIChatResponse {
  tool: string;
  output: string;
  data?: AdvocateLegalDraftData | AdvocateTimelineData | AdvocateExtractionData | AdvocatePrecedentData | any;
}

export async function sendAdvocateAIChat(
  tool: string,
  query: string,
  caseId?: string
): Promise<AdvocateAIChatResponse> {
  return authedRequest<AdvocateAIChatResponse>(`${API_BASE_URL}/advocate/ai/chat`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ tool, query, caseId })
  });
}

export async function generateAdvocateDraft(
  query: string,
  caseId?: string
): Promise<{ success: boolean; tool: 'drafting'; output: string; data: AdvocateLegalDraftData }> {
  return authedRequest(`${API_BASE_URL}/advocate/ai/draft`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, caseId })
  });
}

export async function generateAdvocateTimeline(
  query: string,
  caseId?: string
): Promise<{ success: boolean; tool: 'timeline'; output: string; data: AdvocateTimelineData }> {
  return authedRequest(`${API_BASE_URL}/advocate/ai/timeline`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, caseId })
  });
}

export async function extractAdvocateFacts(
  query: string,
  caseId?: string
): Promise<{ success: boolean; tool: 'extraction'; output: string; data: AdvocateExtractionData }> {
  return authedRequest(`${API_BASE_URL}/advocate/ai/facts`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, caseId })
  });
}

export async function researchAdvocatePrecedents(
  query: string,
  options?: { court?: string; jurisdiction?: string; topK?: number }
): Promise<{ success: boolean; tool: 'research'; output: string; data: AdvocatePrecedentData }> {
  return authedRequest(`${API_BASE_URL}/advocate/ai/precedents`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, ...options })
  });
}

export async function getHealthStatus(): Promise<{ status: string; groqConfigured: boolean; model: string }> {
  const res = await fetch(`${API_BASE_URL}/ai/health`);
  return await res.json();
}

// PHASE 1: CLIENT DATA INTEGRITY & PERSISTENCE API ENDPOINTS

// ---- Cases ----
export interface LegalCaseSummary {
  id: string;
  clientId?: string;
  title: string;
  practiceArea: string;
  jurisdiction: string;
  proceduralStage: string;
  lastUpdated: string;
  status: 'Analysis in Progress' | 'Ready for Counsel' | 'In Court' | 'Closed';
  readinessScore: number;
  readinessStage: string;
  readinessBreakdown: {
    matterClarity: number;
    facts: number;
    jurisdiction: number;
    legalDomain: number;
    proceduralStage: number;
    documents: number;
    otherEvidence: number;
  };
  caseUnderstanding: Array<{ key: string; label: string; value: string; status: 'verified' | 'pending' | 'missing' }>;
  missingInformation: string[];
  legalDomain: string;
  documents: any[];
  recommendations: any[];
  messages: Array<{ role: string; content: string; timestamp: string }>;
  collectedFacts?: any;
  establishedFacts?: any[];
  discoveryStatus?: string;
  scoreHistory?: any[];
  quickResponses?: string[];
  legalAuthorities?: string[];
}

export interface CasesResponse {
  success: boolean;
  cases: LegalCaseSummary[];
}

export async function fetchClientCases(): Promise<CasesResponse> {
  return authedRequest<CasesResponse>(`${API_BASE_URL}/cases`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

export async function createClientCase(initialPrompt: string): Promise<{ success: boolean; case: LegalCaseSummary }> {
  return authedRequest<{ success: boolean; case: LegalCaseSummary }>(`${API_BASE_URL}/cases`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ initialPrompt })
  });
}

export async function fetchClientCase(caseId: string): Promise<{ success: boolean; case: LegalCaseSummary }> {
  return authedRequest<{ success: boolean; case: LegalCaseSummary }>(`${API_BASE_URL}/cases/${encodeURIComponent(caseId)}`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

export async function updateClientCaseTitle(caseId: string, title: string): Promise<{ success: boolean; case: LegalCaseSummary }> {
  return authedRequest<{ success: boolean; case: LegalCaseSummary }>(`${API_BASE_URL}/cases/${encodeURIComponent(caseId)}`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title })
  });
}

// ---- Documents (Vault: real file upload, search/filter, Groq intelligence, contextual Q&A) ----
export interface DocumentRecord {
  id: string;
  client_id?: string;
  case_id: string | null;
  name: string;
  size: string;
  size_bytes?: number | null;
  type: string;
  category: string;
  document_type: string;
  summary: string;
  upload_date: string;
  analysis_status: string;
  extraction_status?: string;
  extraction_engine?: string | null;
  has_file?: boolean;
  has_extracted_text?: boolean;
  text_length?: number;
  page_count?: number;
  created_at: string;
  updated_at: string;
  analysis?: any;
}

export interface DocumentCounts {
  ALL: number;
  IDENTITY: number;
  CASE_DOCUMENT: number;
  SUPPORTING_EVIDENCE: number;
  PERSONAL: number;
  [key: string]: number;
}

export interface DocumentsResponse {
  success: boolean;
  documents: DocumentRecord[];
  total?: number;
  filteredCount?: number;
  counts?: DocumentCounts;
}

export interface DocumentFilterParams {
  category?: string;
  search?: string;
  status?: string;
  fileType?: string;
  dateFrom?: string;
  dateTo?: string;
}

export async function fetchClientDocuments(params?: DocumentFilterParams): Promise<DocumentsResponse> {
  const qs = new URLSearchParams();
  if (params?.category && params.category !== 'ALL') qs.set('category', params.category);
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  if (params?.status && params.status !== 'ALL') qs.set('status', params.status);
  if (params?.fileType && params.fileType !== 'all') qs.set('fileType', params.fileType);
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  const query = qs.toString();
  return authedRequest<DocumentsResponse>(`${API_BASE_URL}/documents${query ? `?${query}` : ''}`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

/** Upload an actual file via multipart FormData with real XHR progress reporting. */
export function uploadClientDocumentFile(
  file: File,
  options?: { category?: string; caseId?: string },
  onProgress?: (percent: number) => void
): Promise<{ success: boolean; document: DocumentRecord; message?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE_URL}/documents`, true);

    const token = getStoredToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
      }
    };

    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = null;
      }
      if (xhr.status === 401) {
        handleUnauthorized();
        return reject(new Error('Session expired. Please sign in again.'));
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.success) {
        if (onProgress) onProgress(100);
        return resolve(data);
      }
      return reject(new Error(data?.message || data?.error || `Upload failed (${xhr.status})`));
    };

    xhr.onerror = () => reject(new Error('Network error during upload. Please check your connection and try again.'));
    xhr.ontimeout = () => reject(new Error('Upload timed out. Please try again.'));
    xhr.timeout = 60000;

    const formData = new FormData();
    formData.append('file', file);
    if (options?.category && options.category !== 'AUTO') {
      formData.append('category', options.category);
    }
    if (options?.caseId) {
      formData.append('caseId', options.caseId);
    }

    xhr.send(formData);
  });
}

/** Authenticated blob fetch for secure PDF/image preview & download (never leaks tokens in URLs). */
export async function fetchClientDocumentBlob(docId: string, download = false): Promise<{ blob: Blob; contentType: string }> {
  const res = await fetch(
    `${API_BASE_URL}/documents/${encodeURIComponent(docId)}/file${download ? '?download=1' : ''}`,
    { method: 'GET', headers: getAuthHeaders() }
  );
  if (res.status === 401) {
    handleUnauthorized();
    throw new Error('Session expired. Please sign in again.');
  }
  if (!res.ok) {
    let msg = `Unable to load file (${res.status})`;
    try {
      const errData = await res.json();
      msg = errData.message || errData.error || msg;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  return { blob, contentType: res.headers.get('content-type') || blob.type || 'application/octet-stream' };
}

export async function updateClientDocumentApi(
  docId: string,
  updates: { name?: string; category?: string; caseId?: string | null }
): Promise<{ success: boolean; document: DocumentRecord }> {
  return authedRequest<{ success: boolean; document: DocumentRecord }>(`${API_BASE_URL}/documents/${encodeURIComponent(docId)}`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(updates)
  });
}

export async function storeClientDocument(
  file: { name: string; size: string; type: string },
  caseId?: string
): Promise<{ success: boolean; document: DocumentRecord }> {
  return authedRequest<{ success: boolean; document: DocumentRecord }>(`${API_BASE_URL}/documents`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      filename: file.name,
      fileSize: file.size || '1.2 MB',
      fileType: file.type || 'application/pdf',
      caseId: caseId || null
    })
  });
}

export async function deleteClientDocument(docId: string): Promise<{ success: boolean; message: string }> {
  return authedRequest<{ success: boolean; message: string }>(`${API_BASE_URL}/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
}

export interface AnalyzeDocumentResponse {
  success: boolean;
  analysis: any;
  analysisStatus: string;
  caseId: string | null;
  alreadyAnalyzed: boolean;
  document?: DocumentRecord;
  error?: string;
  message?: string;
}

export async function analyzeClientDocument(docId: string, options?: { force?: boolean }): Promise<AnalyzeDocumentResponse> {
  return authedRequest<AnalyzeDocumentResponse>(`${API_BASE_URL}/documents/${encodeURIComponent(docId)}/analyze`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ force: options?.force === true })
  });
}

export interface DocumentChatMessage {
  id: string;
  docId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: string[];
  createdAt: string;
}

export async function fetchDocumentMessagesApi(docId: string): Promise<{ success: boolean; messages: DocumentChatMessage[] }> {
  return authedRequest<{ success: boolean; messages: DocumentChatMessage[] }>(
    `${API_BASE_URL}/documents/${encodeURIComponent(docId)}/messages`,
    { method: 'GET', headers: getAuthHeaders() }
  );
}

export async function askDocumentQuestionApi(
  docId: string,
  question: string
): Promise<{
  success: boolean;
  answer: string;
  citations: string[];
  model: string;
  messages: DocumentChatMessage[];
}> {
  return authedRequest(
    `${API_BASE_URL}/documents/${encodeURIComponent(docId)}/ask`,
    {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ question })
    }
  );
}

export async function clearDocumentMessagesApi(docId: string): Promise<{ success: boolean; message: string }> {
  return authedRequest(
    `${API_BASE_URL}/documents/${encodeURIComponent(docId)}/messages`,
    { method: 'DELETE', headers: getAuthHeaders() }
  );
}

// ---- Saved Advocates ----
export interface SavedAdvocatesResponse {
  success: boolean;
  advocates: any[];
}

export async function fetchSavedAdvocates(): Promise<SavedAdvocatesResponse> {
  return authedRequest<SavedAdvocatesResponse>(`${API_BASE_URL}/saved-advocates`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

export async function saveAdvocateApi(advocate: any): Promise<{ success: boolean; advocate: any }> {
  return authedRequest<{ success: boolean; advocate: any }>(`${API_BASE_URL}/saved-advocates`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ advocate })
  });
}

export async function removeSavedAdvocateApi(advocateId: string): Promise<{ success: boolean; message: string }> {
  return authedRequest<{ success: boolean; message: string }>(`${API_BASE_URL}/saved-advocates/${encodeURIComponent(advocateId)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
}

// ---- Profile ----
export interface ProfileResponse {
  success: boolean;
  user: AuthUserResponse;
}

export async function fetchClientProfile(): Promise<ProfileResponse> {
  return authedRequest<ProfileResponse>(`${API_BASE_URL}/profile`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

export async function updateClientProfile(updates: {
  name?: string;
  phone?: string;
  preferredLanguage?: string;
  privacyConsent?: boolean;
  avatar?: string;
}): Promise<ProfileResponse> {
  return authedRequest<ProfileResponse>(`${API_BASE_URL}/profile`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(updates)
  });
}

// ---- Bookings ----
export interface CreateBookingInput {
  advocateId: string;
  advocateName?: string;
  matterTitle: string;
  date: string;
  timeSlot: string;
  fee?: string;
  advocateAvatar?: string;
  advocateTitle?: string;
}

export async function createClientBooking(input: CreateBookingInput): Promise<{ success: boolean; booking: any }> {
  return authedRequest<{ success: boolean; booking: any }>(`${API_BASE_URL}/consultations/bookings`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input)
  });
}

// ---- ADVOCATE DIRECTORY & RECOMMENDATIONS ----
export interface DirectoryAdvocateSummary {
  advocateId: string;
  name: string;
  avatar?: string;
  title?: string;
  practiceAreas: string[];
  jurisdiction: string;
  court: string;
  experienceYears: number;
  consultationFee?: string;
  verificationStatus: string;
  verifiedCaseCount: number;
  location?: string;
  bio?: string;
}

export interface RecommendationResponse {
  success: boolean;
  caseId: string;
  ready: boolean;
  recommendations: any[];
  allAdvocates: DirectoryAdvocateSummary[];
}

export async function fetchCaseRecommendations(caseId: string, budget?: number): Promise<RecommendationResponse> {
  const params = new URLSearchParams();
  if (budget !== undefined && budget !== null) params.set('budget', String(budget));
  const qs = params.toString();
  return authedRequest<RecommendationResponse>(`${API_BASE_URL}/advocates/recommendations/${encodeURIComponent(caseId)}${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

export async function fetchAdvocatesDirectory(): Promise<{ success: boolean; advocates: DirectoryAdvocateSummary[] }> {
  return authedRequest<{ success: boolean; advocates: DirectoryAdvocateSummary[] }>(`${API_BASE_URL}/advocates`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

// ---- ADVOCATE WORKSPACE ----
export interface AdvocateWorkspaceStats {
  pendingRequests: number;
  upcomingConsultations: number;
  activeClients: number;
  verifiedCaseRecords: number;
  totalConsultations: number;
  totalMatters: number;
}

export async function fetchAdvocateWorkspaceStats(): Promise<{
  success: boolean;
  stats: AdvocateWorkspaceStats;
  recentRequests: any[];
  upcoming: any[];
}> {
  return authedRequest(`${API_BASE_URL}/advocate/stats`, { method: 'GET', headers: getAuthHeaders() });
}

export interface AdvocateCaseHistoryRecord {
  id: string;
  case_title: string;
  court: string;
  year: number;
  case_type: string;
  practice_area: string;
  jurisdiction: string;
  outcome: string;
  status: string;
  verification_status?: string;
  doc_file_key?: string | null;
  created_at: string;
}

export async function fetchAdvocateCaseHistory(): Promise<{ success: boolean; records: AdvocateCaseHistoryRecord[] }> {
  return authedRequest(`${API_BASE_URL}/advocate/case-history`, { method: 'GET', headers: getAuthHeaders() });
}

export async function createAdvocateCaseHistory(input: {
  caseTitle: string;
  court?: string;
  year?: number;
  caseType?: string;
  practiceArea?: string;
  jurisdiction?: string;
  outcome?: string;
  status?: string;
}): Promise<{ success: boolean; record: AdvocateCaseHistoryRecord }> {
  return authedRequest(`${API_BASE_URL}/advocate/case-history`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input)
  });
}

export async function updateAdvocateCaseHistory(id: string, input: Partial<{
  caseTitle: string;
  court: string;
  year: number;
  caseType: string;
  practiceArea: string;
  jurisdiction: string;
  outcome: string;
  status: string;
}>): Promise<{ success: boolean; record: AdvocateCaseHistoryRecord }> {
  return authedRequest(`${API_BASE_URL}/advocate/case-history/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input)
  });
}

export async function deleteAdvocateCaseHistory(id: string): Promise<{ success: boolean; message: string }> {
  return authedRequest(`${API_BASE_URL}/advocate/case-history/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
}

export interface AdvocateProfile {
  advocateId: string;
  name: string;
  avatar?: string;
  email?: string;
  title?: string;
  barNumber?: string;
  phone?: string;
  practiceAreas: string[];
  jurisdiction: string;
  court: string;
  experienceYears: number;
  consultationFee: string;
  bio: string;
  location: string;
  languages: string[];
  verificationStatus: string;
}

export async function fetchAdvocateProfile(): Promise<{ success: boolean; profile: AdvocateProfile }> {
  return authedRequest(`${API_BASE_URL}/advocate/profile`, { method: 'GET', headers: getAuthHeaders() });
}

export async function updateAdvocateProfile(profile: Partial<AdvocateProfile>): Promise<{ success: boolean; profile: AdvocateProfile }> {
  return authedRequest(`${API_BASE_URL}/advocate/profile`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(profile)
  });
}

export async function fetchClientMatters(clientId: string): Promise<{
  success: boolean;
  client: { id: string; name: string; avatar?: string; email?: string };
  matters: any[];
}> {
  return authedRequest(`${API_BASE_URL}/advocate/clients/${encodeURIComponent(clientId)}/cases`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
}

// ---- PHASE 9: LEGAL SEMANTIC RESEARCH & RAG ----
export interface LegalEvidence {
  rank: number;
  similarity: number;
  distance: number;
  document_id: string;
  chunk_id: string;
  text: string;
  title: string | null;
  court: string | null;
  jurisdiction: string | null;
  document_type: string | null;
  practice_area: string | null;
  year: string | null;
  act: string | null;
  section: string | null;
  page: string | null;
  paragraph: string | null;
  case_id: string | null;
  advocate_id: string | null;
  s3_bucket: string | null;
  s3_key: string | null;
  s3_version_id: string | null;
  source_url: string | null;
  text_reference: string;
  corpus_source: string;
}

export interface LegalCitation {
  index: number;
  document_id: string;
  chunk_id: string;
  title: string | null;
  court: string | null;
  year: string | null;
  act: string | null;
  section: string | null;
  page: string | null;
  paragraph: string | null;
  s3_key: string | null;
  s3_version_id: string | null;
}

export interface LegalEmbeddingInfo {
  provider: string;
  model: string;
  dimension: number;
  fixture: boolean;
}

export interface LegalSearchResponse {
  status: string;
  query: string;
  empty: boolean;
  filters: Record<string, any> | null;
  top_k: number;
  index: string;
  embedding: LegalEmbeddingInfo;
  evidence: LegalEvidence[];
  retrieval_stats: {
    returned: number;
    scanned: number;
    visited: number;
    elapsed_ms: number;
    fallback_exact_scan: boolean;
    total_vectors: number;
  };
}

export interface LegalRagResponse {
  status: string;
  question: string;
  answer: string;
  insufficient: boolean;
  model: string;
  provider: string;
  fixture: boolean;
  latency_ms: number;
  citations: LegalCitation[];
  evidence: LegalEvidence[];
  embedding: LegalEmbeddingInfo;
  retrieval_stats: LegalSearchResponse['retrieval_stats'];
}

export interface AdvocateCaseGroup {
  advocate_id: string;
  best_similarity: number;
  count: number;
  practice_areas: string[];
  cases: LegalEvidence[];
}

export interface LegalStackStatus {
  status: string;
  corpus: {
    country: string;
    prefixRoot: string;
    sourceType: string;
    realCorpus: boolean;
    label: string;
  };
  vdb: { connected: boolean; url: string; vectors?: number; dimension?: number; error?: string };
  embedding: LegalEmbeddingInfo;
  manifest: { documents: number; chunks: number };
  lastRun: any;
  realCorpus: boolean;
  notice?: string;
}

export interface LegalCorpusDocument {
  document_id: string;
  s3_key: string;
  s3_version_id: string;
  country: string;
  title: string;
  document_type: string;
  status: string;
  chunk_count: number;
  source_url?: string | null;
  retrieved_at?: string | null;
  ingested_at: string;
}

export async function fetchLegalStatus(): Promise<LegalStackStatus> {
  return authedRequest(`${API_BASE_URL}/legal/health`, { method: 'GET', headers: getAuthHeaders() });
}

export async function fetchLegalDocuments(): Promise<{ status: string; documents: LegalCorpusDocument[]; documentsCount: number; chunks: number }> {
  return authedRequest(`${API_BASE_URL}/legal/corpus/documents`, { method: 'GET', headers: getAuthHeaders() });
}

export async function searchLegalCorpus(
  query: string,
  filters?: Record<string, any>,
  topK = 10
): Promise<LegalSearchResponse> {
  return authedRequest(`${API_BASE_URL}/legal/search`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, filters: filters || undefined, topK })
  });
}

export async function askLegalResearch(
  question: string,
  filters?: Record<string, any>,
  topK = 8
): Promise<LegalRagResponse> {
  return authedRequest(`${API_BASE_URL}/legal/rag`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ question, filters: filters || undefined, topK })
  });
}

export async function fetchAdvocateCaseGroups(
  query: string,
  filters?: Record<string, any>,
  topK = 20
): Promise<{ status: string; query: string; groups: AdvocateCaseGroup[]; top_k: number }> {
  return authedRequest(`${API_BASE_URL}/legal/advocate-cases`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, filters: filters || undefined, topK })
  });
}

/** Build the authenticated corpus-file URL for the given corpus key.
 *  Shared by (and only by) the browser-open helper so every caller opens PDFs
 *  through the same path: GET /legal/corpus/file?key=<encoded key>. */
export function corpusFileUrl(key: string, baseUrl: string = API_BASE_URL): string {
  return `${baseUrl}/legal/corpus/file?key=${encodeURIComponent(key)}`;
}

/** Browser-open a corpus document (PDF). The file endpoint is JWT-protected and
 *  the JWT lives in localStorage, so a plain <a href> CANNOT open it (a new tab
 *  would get 401). Instead:
 *    1. open the destination tab synchronously within the click gesture
 *       (window.open('') executed before any await → popup blockers allow it),
 *    2. fetch the PDF with the Authorization header,
 *    3. read it as a Blob and navigate the already-open tab to an object URL.
 *  Content-Type stays application/pdf, so the browser's PDF viewer renders it. */
export async function openCorpusPdf(key: string): Promise<{ ok: boolean; error?: string }> {
  const token = getStoredToken();
  if (!token) return { ok: false, error: 'Not authenticated' };
  if (!key) return { ok: false, error: 'Missing document key' };
  const url = corpusFileUrl(key);
  const win = typeof window !== 'undefined' ? window.open('', 'nyayai-corpus-viewer') : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      win?.close();
      return { ok: false, error: body?.error || `HTTP ${res.status}` };
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    if (win) {
      win.location.href = objectUrl;
    } else {
      // popup blocked: fall back to a temporary anchor
      const a = document.createElement('a');
      a.href = objectUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    return { ok: true };
  } catch (err: any) {
    win?.close();
    return { ok: false, error: err?.message || String(err) };
  }
}

/** Deprecated alias — use openCorpusPdf (identical behavior). */
export const openCorpusFile = openCorpusPdf;
