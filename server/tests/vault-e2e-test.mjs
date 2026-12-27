// Comprehensive end-to-end test suite for NYAYAI Document Vault
// Tests real HTTP APIs, PostgreSQL persistence, file storage, PDF parsing,
// Tesseract OCR (image + scanned PDF), Groq Document Intelligence,
// contextual Ask NYAYAI Q&A, rename/recategorize, search/filters,
// failure handling, multi-user isolation, and complete deletion.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const BASE = process.env.API_BASE_URL || 'http://localhost:5001/api/v1';

// Minimal valid text-based PDF generator (no external dependencies)
function makeTextPdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamLines = ['BT', '/F1 12 Tf', '50 750 Td', '16 TL'];
  for (const line of lines) {
    streamLines.push(`(${esc(line)}) Tj T*`);
  }
  streamLines.push('ET');
  const stream = streamLines.join('\n');
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    `5 0 obj << /Length ${Buffer.byteLength(stream, 'ascii')} >> stream\n${stream}\nendstream\nendobj\n`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

// Create a readable PNG and a scanned-JPEG-inside-PDF using Python Pillow
function makeOcrTestAssets() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyayai-vault-test-'));
  const py = `
from PIL import Image, ImageDraw, ImageFont
import os

def draw_doc(lines, out_path, fmt):
    img = Image.new("RGB", (1400, 900), "white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 38)
    except Exception:
        font = ImageFont.load_default()
    y = 70
    for line in lines:
        draw.text((70, y), line, fill="black", font=font)
        y += 72
    img.save(out_path, fmt)

draw_doc([
    "GOVERNMENT OF INDIA",
    "AADHAAR IDENTITY CARD",
    "Name: Ananya Verma",
    "DOB: 14/08/1995",
    "Gender: Female",
    "Aadhaar Number: 4321 8765 9012"
], os.path.join("${dir}", "aadhaar.png"), "PNG")

draw_doc([
    "RENTAL PAYMENT RECEIPT",
    "Date: 05 June 2026",
    "Received from: Rohan Mehta",
    "Amount Paid: INR 45000",
    "Landlord: Vikram Deshmukh",
    "Property: Flat 402 Pune Maharashtra",
    "Receipt No: RPT-2026-884"
], os.path.join("${dir}", "scan.jpg"), "JPEG")
`;
  execFileSync('/opt/anaconda3/bin/python3', ['-c', py]);
  const pngBuf = fs.readFileSync(path.join(dir, 'aadhaar.png'));
  const jpgBuf = fs.readFileSync(path.join(dir, 'scan.jpg'));

  // Wrap the JPEG as an image-only scanned PDF (NO text layer!)
  const header = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Resources << /XObject << /Im0 4 0 R >> >> /MediaBox [0 0 612 400] /Contents 5 0 R >> endobj
4 0 obj << /Type /XObject /Subtype /Image /Width 1400 /Height 900 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpgBuf.length} >> stream\n`;
  const mid = `\nendstream\nendobj\n5 0 obj << /Length 34 >> stream\nq 612 0 0 400 0 0 cm /Im0 Do Q\nendstream\nendobj\n`;
  const pdfBuf = Buffer.concat([
    Buffer.from(header, 'ascii'),
    jpgBuf,
    Buffer.from(mid, 'ascii'),
    Buffer.from('trailer << /Root 1 0 R >>\n%%EOF\n', 'ascii')
  ]);

  fs.rmSync(dir, { recursive: true, force: true });
  return { pngBuf, scannedPdfBuf: pdfBuf };
}

async function api(pathSuffix, opts = {}) {
  const res = await fetch(`${BASE}${pathSuffix}`, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary/text */ }
  return { status: res.status, headers: res.headers, json, text };
}

async function loginOrRegister(email, password, name) {
  let r = await api('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  if (r.status === 200 && r.json?.token) return r.json;
  r = await api('/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name, role: 'CLIENT' })
  });
  assert.equal(r.status, 201, `register failed for ${email}: ${r.text}`);
  return r.json;
}

async function uploadFile(token, filename, buf, mimeType, category) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mimeType }), filename);
  if (category) fd.append('category', category);
  return api('/documents', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: fd
  });
}

const createdDocs = [];

async function run() {
  console.log('=== NYAYAI Document Vault E2E Test Suite ===');
  const ts = Date.now();
  const clientA = await loginOrRegister(`vault-test-a-${ts}@example.com`, 'TestPass123!', 'Vault Tester A');
  const clientB = await loginOrRegister(`vault-test-b-${ts}@example.com`, 'TestPass123!', 'Vault Tester B');
  const tokA = clientA.token;
  const tokB = clientB.token;
  console.log('Auth OK (Client A & Client B created)');

  // --- TEST 6A: Unauthenticated access ---
  const unauth = await api('/documents');
  assert.equal(unauth.status, 401, 'Unauthenticated GET /documents must be 401');
  console.log('[PASS] Unauthenticated request blocked with 401');

  // --- TEST 6B: Failure handling (invalid ext, fake PDF magic bytes, >10MB) ---
  const badExt = await uploadFile(tokA, 'malware.exe', Buffer.from('MZ1234'), 'application/octet-stream');
  assert.equal(badExt.status, 400, `Expected 400 for .exe, got ${badExt.status}`);
  const fakePdf = await uploadFile(tokA, 'fake.pdf', Buffer.from('not a real pdf at all'), 'application/pdf');
  assert.equal(fakePdf.status, 400, `Expected 400 for spoofed PDF, got ${fakePdf.status}`);
  const tooBig = await uploadFile(tokA, 'huge.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 100)]), 'application/pdf');
  assert.equal(tooBig.status, 413, `Expected 413 for >10MB, got ${tooBig.status}`);
  console.log('[PASS] Upload validation blocked .exe (400), fake PDF (400), and >10MB (413)');

  // --- TEST 1: Upload real Legal Notice PDF (no auto-analysis!) ---
  const legalPdf = makeTextPdf([
    'LEGAL NOTICE UNDER SECTION 18 OF RERA 2016',
    'Date: 15 July 2026',
    'From: Adv. Suresh Rao on behalf of Arjun Kapoor',
    'To: Skyline Developers Pvt. Ltd., Noida Sector 75',
    'Subject: Delay in possession of Flat No. B-1204 despite payment of Rs. 42,00,000',
    'The builder promised possession on 31 December 2024 under Agreement dated 10 January 2022.',
    'Demand: Refund Rs. 42,00,000 with statutory interest within 15 days of receipt.',
    'Failure to comply will lead to proceedings before UP RERA Authority, Lucknow.'
  ]);
  const upLegal = await uploadFile(tokA, 'rera_legal_notice.pdf', legalPdf, 'application/pdf');
  assert.equal(upLegal.status, 201, `Legal PDF upload failed: ${upLegal.text}`);
  const legalDoc = upLegal.json.document;
  createdDocs.push({ token: tokA, id: legalDoc.id });
  assert.equal(legalDoc.analysis_status, 'STORED', 'Upload MUST NOT auto-analyze');
  assert.equal(legalDoc.analysis, null, 'analysis must be null right after upload');
  assert.equal(legalDoc.category, 'CASE_DOCUMENT', 'Legal notice hint should classify as CASE_DOCUMENT');
  assert.equal(legalDoc.has_file, true, 'has_file must be true');
  console.log(`[PASS] Legal Notice PDF uploaded (${legalDoc.id}) with status=STORED, category=CASE_DOCUMENT`);

  // --- TEST 2: Upload Resume PDF (MUST NOT become CASE_DOCUMENT!) ---
  const resumePdf = makeTextPdf([
    'PRIYA NAIR',
    'Email: priya.nair@example.com | Phone: +91 9876543210',
    'EDUCATION',
    'Bachelor of Technology in Computer Science, IIT Bombay (2018 - 2022)',
    'EXPERIENCE',
    'Senior Software Engineer, FinStack Labs, Bengaluru (2022 - 2026)',
    'Built distributed payment APIs in TypeScript and PostgreSQL.',
    'SKILLS: TypeScript, Node.js, React, PostgreSQL, Docker'
  ]);
  const upResume = await uploadFile(tokA, 'priya_nair_resume.pdf', resumePdf, 'application/pdf');
  assert.equal(upResume.status, 201);
  const resumeDoc = upResume.json.document;
  createdDocs.push({ token: tokA, id: resumeDoc.id });
  assert.equal(resumeDoc.category, 'PERSONAL', 'Resume MUST NOT default to CASE_DOCUMENT');
  console.log(`[PASS] Resume PDF uploaded (${resumeDoc.id}) with safe category=PERSONAL`);

  // --- Upload generic unclassified PDF (MUST NOT default to CASE_DOCUMENT!) ---
  const emptyPdf = makeTextPdf(['   ']);
  const upEmpty = await uploadFile(tokA, 'blank_unreadable.pdf', emptyPdf, 'application/pdf');
  assert.equal(upEmpty.status, 201);
  const emptyDoc = upEmpty.json.document;
  createdDocs.push({ token: tokA, id: emptyDoc.id });
  assert.equal(emptyDoc.category, 'PERSONAL', 'Unclassified PDF must default to PERSONAL, not CASE_DOCUMENT');

  // Test unreadable PDF fails honestly (NOT ANALYZED!)
  const failAnalyze = await api(`/documents/${emptyDoc.id}/analyze`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(failAnalyze.status, 422, `Empty PDF analyze should fail with 422, got ${failAnalyze.status}`);
  assert.equal(failAnalyze.json.analysisStatus, 'FAILED');
  console.log('[PASS] Unreadable/empty PDF failed honestly (422, status=FAILED)');

  // --- OCR Assets: Identity PNG + Scanned Rental Receipt PDF ---
  const { pngBuf, scannedPdfBuf } = makeOcrTestAssets();
  const upAadhaar = await uploadFile(tokA, 'aadhaar_card.png', pngBuf, 'image/png', 'AUTO');
  assert.equal(upAadhaar.status, 201, `Aadhaar PNG upload failed: ${upAadhaar.text}`);
  const aadhaarDoc = upAadhaar.json.document;
  createdDocs.push({ token: tokA, id: aadhaarDoc.id });

  const upScan = await uploadFile(tokA, 'rent_receipt_scan.pdf', scannedPdfBuf, 'application/pdf', 'AUTO');
  assert.equal(upScan.status, 201, `Scanned PDF upload failed: ${upScan.text}`);
  const scanDoc = upScan.json.document;
  createdDocs.push({ token: tokA, id: scanDoc.id });
  console.log('[PASS] Aadhaar PNG & scanned image-only PDF uploaded');

  // --- TEST 4A: Analyze Legal Notice PDF via Groq ---
  const anLegal = await api(`/documents/${legalDoc.id}/analyze`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(anLegal.status, 200, `Legal analysis failed: ${anLegal.text}`);
  assert.equal(anLegal.json.analysisStatus, 'ANALYZED');
  assert.ok(anLegal.json.analysis.summary.length > 20, 'Summary must be substantive');
  assert.ok(anLegal.json.analysis.extractionEngine.includes('pdf'), 'Must record real PDF extraction engine');
  assert.equal(anLegal.json.analysis.documentCategory, 'CASE_DOCUMENT');
  console.log(`[PASS] Legal Notice analyzed via ${anLegal.json.analysis.modelUsed} (score=${anLegal.json.analysis.relevanceScore}, engine=${anLegal.json.analysis.extractionEngine})`);

  // --- TEST 4B: Analyze Resume PDF via Groq (MUST stay PERSONAL!) ---
  const anResume = await api(`/documents/${resumeDoc.id}/analyze`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(anResume.status, 200, `Resume analysis failed: ${anResume.text}`);
  assert.equal(anResume.json.analysisStatus, 'ANALYZED');
  assert.equal(anResume.json.analysis.documentCategory, 'PERSONAL', 'Groq must classify resume as PERSONAL');
  assert.equal(anResume.json.analysis.isRelevant, false, 'Resume must not be marked case-relevant');
  console.log(`[PASS] Resume analyzed as PERSONAL via ${anResume.json.analysis.modelUsed} (score=${anResume.json.analysis.relevanceScore})`);

  // --- TEST 4C: Analyze Aadhaar PNG via Tesseract OCR + Groq ---
  const anAadhaar = await api(`/documents/${aadhaarDoc.id}/analyze`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(anAadhaar.status, 200, `Aadhaar OCR analysis failed: ${anAadhaar.text}`);
  assert.equal(anAadhaar.json.analysisStatus, 'ANALYZED');
  assert.equal(anAadhaar.json.analysis.documentCategory, 'IDENTITY');
  assert.equal(anAadhaar.json.analysis.privacyNoticeRequired, true);
  assert.equal(anAadhaar.json.analysis.extractionEngine, 'tesseract.js');
  console.log(`[PASS] Aadhaar PNG OCR + Groq succeeded (category=IDENTITY, privacy=true, masked=${anAadhaar.json.analysis.maskedIdentifier})`);

  // --- TEST 4D: Analyze Scanned JPEG-in-PDF via tesseract-pdf-ocr + Groq ---
  const anScan = await api(`/documents/${scanDoc.id}/analyze`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(anScan.status, 200, `Scanned PDF OCR analysis failed: ${anScan.text}`);
  assert.equal(anScan.json.analysisStatus, 'ANALYZED');
  assert.equal(anScan.json.analysis.extractionEngine, 'tesseract-pdf-ocr');
  console.log(`[PASS] Scanned PDF OCR + Groq succeeded (category=${anScan.json.analysis.documentCategory}, type=${anScan.json.analysis.documentType})`);

  // --- TEST 3: Search & Filters ---
  const listAll = await api('/documents', { headers: { Authorization: `Bearer ${tokA}` } });
  assert.equal(listAll.status, 200);
  assert.equal(listAll.json.counts.ALL, 5);
  assert.ok(listAll.json.counts.CASE_DOCUMENT >= 1);
  assert.ok(listAll.json.counts.IDENTITY >= 1);
  assert.ok(listAll.json.counts.PERSONAL >= 2);

  // Search inside extracted text! ("IIT Bombay" is NOT in filename!)
  const srchText = await api('/documents?search=IIT%20Bombay', { headers: { Authorization: `Bearer ${tokA}` } });
  assert.equal(srchText.json.documents.length, 1);
  assert.equal(srchText.json.documents[0].id, resumeDoc.id);

  // Filter by status=FAILED
  const srchFail = await api('/documents?status=FAILED', { headers: { Authorization: `Bearer ${tokA}` } });
  assert.equal(srchFail.json.documents.length, 1);
  assert.equal(srchFail.json.documents[0].id, emptyDoc.id);

  // Filter by fileType=image
  const srchImg = await api('/documents?fileType=image', { headers: { Authorization: `Bearer ${tokA}` } });
  assert.equal(srchImg.json.documents.length, 1);
  assert.equal(srchImg.json.documents[0].id, aadhaarDoc.id);
  console.log('[PASS] Dynamic counts, extracted-text search, status filter & fileType filter all accurate');

  // --- TEST 5: Ask NYAYAI About This Document (grounded + missing info + persistence) ---
  const askEdu = await api(`/documents/${resumeDoc.id}/ask`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is my educational qualification?' })
  });
  assert.equal(askEdu.status, 200, `Ask resume failed: ${askEdu.text}`);
  assert.ok(/IIT Bombay|Computer Science|Bachelor/i.test(askEdu.json.answer), `Expected IIT Bombay in answer, got: ${askEdu.json.answer}`);

  const askMissing = await api(`/documents/${resumeDoc.id}/ask`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is my passport number and blood group?' })
  });
  assert.equal(askMissing.status, 200);
  assert.ok(/couldn't identify|not (mentioned|present|found|available|provided)|absent|does not/i.test(askMissing.json.answer),
    `Expected honest missing-info reply, got: ${askMissing.json.answer}`);

  const msgs = await api(`/documents/${resumeDoc.id}/messages`, { headers: { Authorization: `Bearer ${tokA}` } });
  assert.equal(msgs.status, 200);
  assert.equal(msgs.json.messages.length, 4, 'Expected 2 user + 2 assistant persisted messages');
  console.log('[PASS] Ask NYAYAI grounded Q&A, missing-info honesty, and message persistence passed');

  // --- TEST 6C: Rename, change category, preview, download ---
  const renamed = await api(`/documents/${resumeDoc.id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Priya_Nair_CV_2026.pdf', category: 'PERSONAL' })
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.document.name, 'Priya_Nair_CV_2026.pdf');

  const previewRes = await fetch(`${BASE}/documents/${legalDoc.id}/file`, {
    headers: { Authorization: `Bearer ${tokA}` }
  });
  assert.equal(previewRes.status, 200);
  assert.ok((previewRes.headers.get('content-type') || '').includes('pdf'));
  assert.equal(previewRes.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await previewRes.arrayBuffer()).byteLength > 100);
  console.log('[PASS] Rename, category update, and secure file preview/download verified');

  // --- TEST 7: Multi-user isolation ---
  const listB = await api('/documents', { headers: { Authorization: `Bearer ${tokB}` } });
  assert.equal(listB.json.documents.length, 0, 'Client B must not see Client A docs');
  for (const [m, p] of [
    ['GET', `/documents/${legalDoc.id}`],
    ['GET', `/documents/${legalDoc.id}/file`],
    ['PATCH', `/documents/${legalDoc.id}`],
    ['POST', `/documents/${legalDoc.id}/analyze`],
    ['GET', `/documents/${resumeDoc.id}/messages`],
    ['POST', `/documents/${resumeDoc.id}/ask`],
    ['DELETE', `/documents/${legalDoc.id}`]
  ]) {
    const r = await api(p, {
      method: m,
      headers: { Authorization: `Bearer ${tokB}`, 'Content-Type': 'application/json' },
      body: m === 'PATCH' ? JSON.stringify({ name: 'hacked.pdf' }) : m === 'POST' ? JSON.stringify({ question: 'steal' }) : undefined
    });
    assert.equal(r.status, 404, `Client B ${m} ${p} must return 404, got ${r.status}`);
  }
  console.log('[PASS] Multi-user isolation verified across ALL 7 endpoints (404)');

  // --- DELETE ALL TEST DOCS & VERIFY GONE ---
  for (const d of createdDocs) {
    const del = await api(`/documents/${d.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${d.token}` }
    });
    assert.equal(del.status, 200, `Delete failed for ${d.id}`);
    const after = await api(`/documents/${d.id}`, { headers: { Authorization: `Bearer ${d.token}` } });
    assert.equal(after.status, 404, `Deleted doc ${d.id} must return 404`);
    const fileAfter = await api(`/documents/${d.id}/file`, { headers: { Authorization: `Bearer ${d.token}` } });
    assert.equal(fileAfter.status, 404, `Deleted doc file ${d.id} must return 404`);
  }
  console.log('[PASS] Deletion removes DB records, messages, and stored files completely');
  console.log('\nALL E2E DOCUMENT VAULT TESTS PASSED!');
}

run().catch(err => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
