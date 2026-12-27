import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useCaseContext } from '../../context/CaseContext';
import {
  FileText, Upload, Search, Filter, Trash2, RefreshCw, AlertTriangle,
  Lock, FileCheck2, Sparkles, ShieldAlert, Eye, Download, Edit3, Check, X,
  ChevronDown, ChevronUp, MessageSquare, RotateCcw
} from 'lucide-react';
import {
  fetchClientDocuments,
  uploadClientDocumentFile,
  fetchClientDocumentBlob,
  updateClientDocumentApi,
  deleteClientDocument,
  analyzeClientDocument,
  type DocumentRecord,
  type DocumentCounts
} from '../../services/api';
import type { DocumentCategory } from '../../../server/src/types';
import { DocumentAskModal } from './DocumentAskModal';

const CATEGORY_OPTIONS: Array<{ value: DocumentCategory; label: string }> = [
  { value: 'IDENTITY', label: 'Identity Documents' },
  { value: 'CASE_DOCUMENT', label: 'Case Documents' },
  { value: 'SUPPORTING_EVIDENCE', label: 'Supporting Evidence' },
  { value: 'PERSONAL', label: 'Personal / Background' }
];

const CATEGORY_LABEL: Record<string, string> = {
  ALL: 'All Documents',
  IDENTITY: 'Identity Documents',
  CASE_DOCUMENT: 'Case Documents',
  SUPPORTING_EVIDENCE: 'Supporting Evidence',
  PERSONAL: 'Personal / Background'
};

const EMPTY_COUNTS: DocumentCounts = {
  ALL: 0,
  IDENTITY: 0,
  CASE_DOCUMENT: 0,
  SUPPORTING_EVIDENCE: 0,
  PERSONAL: 0
};

export const ClientDocumentVault: React.FC = () => {
  const { activeCaseId } = useCaseContext();

  const [vaultDocuments, setVaultDocuments] = useState<DocumentRecord[]>([]);
  const [counts, setCounts] = useState<DocumentCounts>(EMPTY_COUNTS);
  const [totalDocs, setTotalDocs] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<DocumentCategory | 'ALL'>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [fileTypeFilter, setFileTypeFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  // Upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadCategory, setUploadCategory] = useState<DocumentCategory | 'AUTO'>('AUTO');
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Rename / category edit state
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [isUpdatingDoc, setIsUpdatingDoc] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Delete state
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<DocumentRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Analyze state
  const [analyzingDocId, setAnalyzingDocId] = useState<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [analyzeSuccess, setAnalyzeSuccess] = useState<string | null>(null);
  const [showDetailedAnalysis, setShowDetailedAnalysis] = useState(true);

  // Preview state
  const [previewDoc, setPreviewDoc] = useState<{ doc: DocumentRecord; url: string; contentType: string } | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isDownloadingId, setIsDownloadingId] = useState<string | null>(null);

  // Ask NYAYAI modal state
  const [askDoc, setAskDoc] = useState<DocumentRecord | null>(null);

  // Debounce search input (300 ms)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadDocuments = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetchClientDocuments({
        category: activeCategory,
        search: debouncedSearch,
        status: statusFilter,
        fileType: fileTypeFilter,
        dateFrom,
        dateTo
      });
      const docs = res.documents || [];
      setVaultDocuments(docs);
      if (res.counts) setCounts(res.counts);
      setTotalDocs(res.total ?? (res.counts?.ALL ?? docs.length));
      setSelectedDocId(prev => {
        if (prev && docs.some(d => d.id === prev)) return prev;
        return docs.length ? docs[0].id : null;
      });
    } catch (err: any) {
      setError(err.message || 'Failed to load documents.');
      setVaultDocuments([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeCategory, debouncedSearch, statusFilter, fileTypeFilter, dateFrom, dateTo]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  // Cleanup preview blob URL
  useEffect(() => {
    return () => {
      if (previewDoc?.url) URL.revokeObjectURL(previewDoc.url);
    };
  }, [previewDoc]);

  const selectedDoc = vaultDocuments.find(d => d.id === selectedDocId) || null;

  useEffect(() => {
    setIsRenaming(false);
    setRenameValue(selectedDoc?.name || '');
    setAnalyzeError(null);
    setAnalyzeSuccess(null);
    setActionMessage(null);
  }, [selectedDoc?.id]);

  const hasActiveFilters = statusFilter !== 'ALL' || fileTypeFilter !== 'all' || Boolean(dateFrom) || Boolean(dateTo);

  const clearAllFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setStatusFilter('ALL');
    setFileTypeFilter('all');
    setDateFrom('');
    setDateTo('');
    setActiveCategory('ALL');
  };

  const validateSelectedFile = (file: File): string | null => {
    if (file.size === 0) return 'Selected file is empty.';
    if (file.size > 10 * 1024 * 1024) return 'File size exceeds the 10 MB limit.';
    const allowedExts = ['.pdf', '.png', '.jpg', '.jpeg'];
    const ext = file.name.includes('.') ? '.' + file.name.split('.').pop()?.toLowerCase() : '';
    if (!allowedExts.includes(ext)) {
      return 'Invalid file format. Supported formats: PDF, PNG, JPG, JPEG.';
    }
    const allowedMimes = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg', ''];
    if (!allowedMimes.includes((file.type || '').toLowerCase())) {
      return `Unsupported MIME type (${file.type}). Supported: PDF, PNG, JPG, JPEG.`;
    }
    return null;
  };

  const pickFile = (file: File | undefined | null) => {
    setUploadError(null);
    setUploadSuccess(null);
    setUploadProgress(0);
    if (!file) return;
    const validationError = validateSelectedFile(file);
    if (validationError) {
      setSelectedFile(null);
      setUploadError(validationError);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    pickFile(e.target.files?.[0]);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    pickFile(file);
  };

  const handleUpload = async () => {
    if (!selectedFile || isUploading) return;
    setIsUploading(true);
    setUploadProgress(0);
    setUploadError(null);
    setUploadSuccess(null);

    try {
      const uploadedName = selectedFile.name;
      const res = await uploadClientDocumentFile(
        selectedFile,
        { category: uploadCategory, caseId: activeCaseId || undefined },
        (pct) => setUploadProgress(pct)
      );
      setUploadSuccess(`"${uploadedName}" uploaded and stored securely. Click "Analyze Document" when you want Document Intelligence.`);
      setSelectedFile(null);
      setUploadCategory('AUTO');
      if (fileInputRef.current) fileInputRef.current.value = '';
      // Switch to ALL if the newly uploaded file would be hidden by current filters.
      setActiveCategory('ALL');
      setSearchInput('');
      setDebouncedSearch('');
      setSelectedDocId(res.document.id);
      await loadDocuments();
    } catch (err: any) {
      setUploadError(err.message || 'Failed to upload document.');
      setUploadProgress(0);
    } finally {
      setIsUploading(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!selectedDoc || !renameValue.trim() || isUpdatingDoc) return;
    setIsUpdatingDoc(true);
    setActionMessage(null);
    try {
      await updateClientDocumentApi(selectedDoc.id, { name: renameValue.trim() });
      setIsRenaming(false);
      setActionMessage({ type: 'success', text: 'Document renamed.' });
      await loadDocuments();
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to rename document.' });
    } finally {
      setIsUpdatingDoc(false);
    }
  };

  const handleCategoryChange = async (docId: string, newCategory: DocumentCategory) => {
    setIsUpdatingDoc(true);
    setActionMessage(null);
    try {
      await updateClientDocumentApi(docId, { category: newCategory });
      setActionMessage({ type: 'success', text: `Category updated to ${CATEGORY_LABEL[newCategory]}.` });
      await loadDocuments();
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to update category.' });
    } finally {
      setIsUpdatingDoc(false);
    }
  };

  const handlePreview = async (doc: DocumentRecord) => {
    setIsLoadingPreview(true);
    setActionMessage(null);
    try {
      const { blob, contentType } = await fetchClientDocumentBlob(doc.id, false);
      const url = URL.createObjectURL(blob);
      setPreviewDoc({ doc, url, contentType });
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to open document preview.' });
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const handleDownload = async (doc: DocumentRecord) => {
    setIsDownloadingId(doc.id);
    setActionMessage(null);
    try {
      const { blob } = await fetchClientDocumentBlob(doc.id, true);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err.message || 'Failed to download document.' });
    } finally {
      setIsDownloadingId(null);
    }
  };

  const handleDelete = async (doc: DocumentRecord) => {
    setIsDeleting(true);
    setActionMessage(null);
    try {
      await deleteClientDocument(doc.id);
      setShowDeleteConfirm(null);
      if (selectedDocId === doc.id) setSelectedDocId(null);
      if (previewDoc?.doc.id === doc.id) setPreviewDoc(null);
      if (askDoc?.id === doc.id) setAskDoc(null);
      await loadDocuments();
    } catch (err: any) {
      setError(err.message || 'Failed to delete document.');
      setShowDeleteConfirm(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleAnalyze = async (docId: string, force = false) => {
    setAnalyzingDocId(docId);
    setAnalyzeError(null);
    setAnalyzeSuccess(null);
    try {
      const res = await analyzeClientDocument(docId, { force });
      setAnalyzeSuccess(
        res.alreadyAnalyzed
          ? 'Showing saved Document Intelligence results. Click Re-analyze to run fresh analysis.'
          : 'Document Intelligence analysis completed and saved.'
      );
      setShowDetailedAnalysis(true);
      await loadDocuments();
    } catch (err: any) {
      setAnalyzeError(err.message || 'Document analysis failed. Please try again.');
      await loadDocuments();
    } finally {
      setAnalyzingDocId(null);
    }
  };

  const formatDate = (iso: string) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch {
      return iso;
    }
  };

  const renderStatusBadge = (status: string) => {
    const s = (status || 'STORED').toUpperCase();
    if (s === 'ANALYZED') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-800 border-emerald-200">
          <Sparkles className="w-2.5 h-2.5" />
          ANALYZED
        </span>
      );
    }
    if (s === 'FAILED') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full border bg-rose-50 text-rose-800 border-rose-200">
          <AlertTriangle className="w-2.5 h-2.5" />
          FAILED
        </span>
      );
    }
    if (s === 'REVIEW REQUIRED') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full border bg-amber-50 text-amber-800 border-amber-200">
          <ShieldAlert className="w-2.5 h-2.5" />
          REVIEW REQUIRED
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full border bg-indigo-50 text-indigo-900 border-indigo-200">
        STORED
      </span>
    );
  };

  const analysis = selectedDoc?.analysis;
  const entities = analysis?.extractedEntities;
  const idDetails = analysis?.identificationDetails;
  const bgDetails = analysis?.backgroundDetails;

  return (
    <div className="flex-1 bg-[#FAF8F5] p-4 sm:p-6 lg:p-8 overflow-y-auto space-y-6">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E8E2D5] pb-4">
        <div>
          <span className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-900 bg-indigo-50 px-3 py-1 rounded-full border border-indigo-100">
            Secure Document Vault
          </span>
          <h1 className="text-2xl font-extrabold text-slate-950 mt-1">Legal Case Document Vault</h1>
          <p className="text-xs text-slate-600 font-medium mt-0.5">
            Store, organize, preview, analyze, and question your legal documents securely.
          </p>
        </div>
        <div className="flex items-center space-x-3">
          <div className="bg-[#FCFBF7] border border-[#EFEBE1] px-4 py-2 rounded-2xl shadow-xs text-center">
            <span className="text-[10px] font-black uppercase text-slate-400 block">Total Vault Docs</span>
            <span className="text-base font-extrabold text-slate-950">{totalDocs}</span>
          </div>
        </div>
      </div>

      {/* PRIVACY NOTICE */}
      <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex items-start space-x-3 text-xs">
        <Lock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-extrabold text-slate-900">Sensitive Document Privacy Protection</div>
          <p className="text-slate-700 leading-relaxed font-medium">
            Documents are stored securely in your private vault and are only analyzed when you explicitly choose to run Document Intelligence or ask a question about the document.
            Analysis never runs automatically on upload.
          </p>
        </div>
      </div>

      {/* CATEGORY TABS & SEARCH / FILTER */}
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 border-b border-[#E8E2D5] pb-3">
          {[
            { id: 'ALL', label: 'All Documents', count: counts.ALL ?? totalDocs },
            { id: 'IDENTITY', label: 'Identity Documents', count: counts.IDENTITY || 0 },
            { id: 'CASE_DOCUMENT', label: 'Case Documents', count: counts.CASE_DOCUMENT || 0 },
            { id: 'SUPPORTING_EVIDENCE', label: 'Supporting Evidence', count: counts.SUPPORTING_EVIDENCE || 0 },
            { id: 'PERSONAL', label: 'Personal / Background', count: counts.PERSONAL || 0 }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveCategory(tab.id as any)}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-smooth flex items-center space-x-1.5 cursor-pointer ${
                activeCategory === tab.id
                  ? 'bg-slate-950 text-white shadow-xs'
                  : 'bg-[#FCFBF7] text-slate-700 border border-[#EFEBE1] hover:bg-slate-100'
              }`}
            >
              <span>{tab.label}</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full ${
                activeCategory === tab.id ? 'bg-amber-400 text-slate-950 font-black' : 'bg-slate-200 text-slate-700'
              }`}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search by title, filename, type, category, or extracted text..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="w-full bg-[#FCFBF7] text-xs text-slate-900 pl-10 pr-9 py-2.5 rounded-xl border border-[#EFEBE1] focus:outline-none focus:ring-2 focus:ring-indigo-900/20 shadow-xs font-medium"
            />
            {searchInput && (
              <button
                onClick={() => { setSearchInput(''); setDebouncedSearch(''); }}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={() => setShowFilters(v => !v)}
              className={`inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                showFilters || hasActiveFilters
                  ? 'bg-indigo-950 text-amber-400 border-indigo-950'
                  : 'bg-[#FCFBF7] text-slate-700 border-[#EFEBE1] hover:bg-slate-100'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Filters{hasActiveFilters ? ' • Active' : ''}</span>
            </button>
            <span className="font-bold text-[11px] uppercase text-slate-500 px-2">
              {vaultDocuments.length} shown
            </span>
          </div>
        </div>

        {/* FILTER PANEL */}
        {showFilters && (
          <div className="bg-white rounded-2xl border border-[#E8E2D5] p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-[10px] font-black uppercase text-slate-500">Analysis Status</span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="w-full bg-[#FAF8F5] border border-[#E8E2D5] rounded-xl px-3 py-2 font-semibold text-slate-800"
              >
                <option value="ALL">All Statuses</option>
                <option value="STORED">Stored (Not Analyzed)</option>
                <option value="ANALYZED">Analyzed</option>
                <option value="FAILED">Failed</option>
                <option value="REVIEW REQUIRED">Review Required</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-black uppercase text-slate-500">File Type</span>
              <select
                value={fileTypeFilter}
                onChange={(e) => setFileTypeFilter(e.target.value)}
                className="w-full bg-[#FAF8F5] border border-[#E8E2D5] rounded-xl px-3 py-2 font-semibold text-slate-800"
              >
                <option value="all">All Types</option>
                <option value="pdf">PDF Only</option>
                <option value="image">Images (PNG/JPG)</option>
                <option value="png">PNG Only</option>
                <option value="jpeg">JPG / JPEG Only</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-black uppercase text-slate-500">Uploaded From</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full bg-[#FAF8F5] border border-[#E8E2D5] rounded-xl px-3 py-2 font-semibold text-slate-800"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-black uppercase text-slate-500">Uploaded To</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full bg-[#FAF8F5] border border-[#E8E2D5] rounded-xl px-3 py-2 font-semibold text-slate-800"
              />
            </label>

            <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
              <button
                onClick={clearAllFilters}
                className="text-xs font-bold text-indigo-900 hover:text-indigo-700 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Clear all filters & search</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* UPLOAD DROPZONE */}
      <div className="bg-[#FCFBF7] rounded-3xl border border-[#EFEBE1] shadow-card p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <Upload className="w-4 h-4 text-amber-500" />
              <span>Upload New Document</span>
            </h3>
            <p className="text-xs text-slate-500 font-medium">
              Supported formats: PDF, PNG, JPG, JPEG (Max 10 MB per file).
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <span className="font-bold text-slate-600">Category:</span>
            <select
              value={uploadCategory}
              onChange={(e) => setUploadCategory(e.target.value as any)}
              disabled={isUploading}
              className="bg-white border border-[#E8E2D5] rounded-xl px-3 py-1.5 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-900/20"
            >
              <option value="AUTO">Auto-detect (safe default)</option>
              {CATEGORY_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
        </div>

        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`border-2 border-dashed rounded-2xl p-6 text-center space-y-3 transition-smooth ${
            isDragging
              ? 'border-indigo-900 bg-indigo-50/70'
              : 'border-slate-300 hover:border-indigo-900/50 bg-slate-50/50'
          }`}
        >
          <FileCheck2 className={`w-10 h-10 mx-auto ${isDragging ? 'text-amber-500' : 'text-indigo-900'}`} />
          <div className="space-y-1">
            <p className="text-xs font-extrabold text-slate-900">
              {isDragging ? 'Drop your file to select it' : 'Drag & drop your legal document here, or browse files'}
            </p>
            <p className="text-[11px] text-slate-500">
              Files are validated and stored securely in your private vault. No AI runs until you choose Analyze Document.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <label className={`bg-slate-950 hover:bg-slate-900 text-white font-extrabold text-xs px-5 py-2.5 rounded-xl shadow-subtle cursor-pointer inline-flex items-center space-x-2 transition-smooth ${isUploading ? 'opacity-50 pointer-events-none' : ''}`}>
              <Upload className="w-3.5 h-3.5 text-amber-400" />
              <span>Browse Files</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                onChange={handleFileSelect}
                disabled={isUploading}
                className="hidden"
              />
            </label>

            {selectedFile && (
              <button
                onClick={handleUpload}
                disabled={isUploading}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs px-6 py-2.5 rounded-xl shadow-sm transition-smooth inline-flex items-center space-x-2 cursor-pointer disabled:opacity-50"
              >
                {isUploading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Uploading {uploadProgress}%...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" />
                    <span>Store Document</span>
                  </>
                )}
              </button>
            )}
          </div>

          {selectedFile && (
            <div className="space-y-2 max-w-md mx-auto">
              <div className="inline-flex items-center space-x-2 bg-indigo-50 border border-indigo-200 text-indigo-950 text-xs font-bold px-3.5 py-1.5 rounded-xl">
                <span className="truncate max-w-[260px]">Selected: {selectedFile.name}</span>
                <span className="text-indigo-700">({selectedFile.size < 1024 * 1024 ? `${(selectedFile.size / 1024).toFixed(1)} KB` : `${(selectedFile.size / (1024 * 1024)).toFixed(2)} MB`})</span>
                {!isUploading && (
                  <button
                    onClick={() => {
                      setSelectedFile(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    aria-label="Remove selected file"
                    className="text-indigo-600 hover:text-rose-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {isUploading && (
                <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-amber-500 transition-all duration-150"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {uploadError && (
            <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 p-3 rounded-xl max-w-lg mx-auto flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{uploadError}</span>
            </div>
          )}

          {uploadSuccess && (
            <div className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 p-3 rounded-xl max-w-lg mx-auto flex items-center space-x-2">
              <FileCheck2 className="w-4 h-4 shrink-0" />
              <span>{uploadSuccess}</span>
            </div>
          )}
        </div>
      </div>

      {/* VAULT DOCUMENTS + DETAIL */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* DOCUMENT LIST */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Vault Documents ({vaultDocuments.length})
            </h3>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[0, 1, 2].map(i => (
                <div key={i} className="bg-[#FCFBF7] p-4 rounded-2xl border border-[#EFEBE1] animate-pulse space-y-2">
                  <div className="h-3.5 bg-slate-200 rounded w-2/3" />
                  <div className="h-3 bg-slate-100 rounded w-full" />
                  <div className="h-2.5 bg-slate-100 rounded w-1/2" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="bg-[#FCFBF7] p-8 rounded-3xl border border-[#EFEBE1] text-center space-y-3">
              <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
              <p className="text-xs font-bold text-rose-600">{error}</p>
              <button onClick={loadDocuments} className="text-xs font-bold text-indigo-900 hover:text-indigo-700 underline cursor-pointer">
                Try again
              </button>
            </div>
          ) : !vaultDocuments.length ? (
            <div className="bg-[#FCFBF7] p-8 rounded-3xl border border-[#EFEBE1] text-center space-y-3">
              <FileText className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-xs font-bold text-slate-600">
                {totalDocs === 0
                  ? 'No documents yet. Upload your first document above.'
                  : 'No documents match your current search or filters.'}
              </p>
              {totalDocs > 0 && (
                <button
                  onClick={clearAllFilters}
                  className="text-xs font-bold text-indigo-900 hover:text-indigo-700 underline cursor-pointer"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            vaultDocuments.map((doc) => {
              const isSelected = doc.id === selectedDocId;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => setSelectedDocId(doc.id)}
                  className={`w-full text-left p-4 rounded-2xl border transition-smooth cursor-pointer space-y-2.5 ${
                    isSelected
                      ? 'bg-white border-indigo-950 shadow-card ring-2 ring-indigo-950/10'
                      : 'bg-[#FCFBF7] border-[#EFEBE1] hover:border-slate-300 shadow-xs'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center space-x-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-indigo-900 shrink-0" />
                      <span className="text-xs font-extrabold text-slate-950 truncate">{doc.name}</span>
                    </div>
                    {renderStatusBadge(doc.analysis_status)}
                  </div>

                  {doc.summary && (
                    <p className="text-xs text-slate-600 font-medium line-clamp-2">{doc.summary}</p>
                  )}

                  <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-100">
                    <span className="truncate">{doc.size} • {doc.document_type || CATEGORY_LABEL[doc.category] || 'Document'}</span>
                    <span className="shrink-0">{formatDate(doc.upload_date || doc.created_at)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* DOCUMENT DETAIL */}
        <div className="lg:col-span-7">
          {selectedDoc ? (
            <div className="bg-white rounded-3xl border border-[#EFEBE1] shadow-card p-6 space-y-5">
              {/* HEADER + INLINE RENAME */}
              <div className="flex items-start justify-between border-b border-slate-100 pb-4 gap-4">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-900 bg-indigo-50 px-2.5 py-0.5 rounded border border-indigo-100">
                      {CATEGORY_LABEL[selectedDoc.category] || selectedDoc.category}
                    </span>
                    <span className="text-xs font-bold text-slate-500">
                      {selectedDoc.document_type || 'Document'}
                    </span>
                  </div>

                  {isRenaming ? (
                    <div className="flex items-center gap-2 pt-0.5">
                      <input
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleRenameSubmit();
                          if (e.key === 'Escape') {
                            setIsRenaming(false);
                            setRenameValue(selectedDoc.name);
                          }
                        }}
                        className="flex-1 text-sm font-extrabold text-slate-950 bg-[#FAF8F5] border border-indigo-900/30 rounded-lg px-2.5 py-1 focus:outline-none focus:ring-2 focus:ring-indigo-900/20"
                        autoFocus
                      />
                      <button
                        onClick={handleRenameSubmit}
                        disabled={isUpdatingDoc || !renameValue.trim()}
                        aria-label="Save new name"
                        className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => { setIsRenaming(false); setRenameValue(selectedDoc.name); }}
                        aria-label="Cancel rename"
                        className="p-1.5 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-extrabold text-slate-950 leading-tight break-all">
                        {selectedDoc.name}
                      </h3>
                      <button
                        onClick={() => { setRenameValue(selectedDoc.name); setIsRenaming(true); }}
                        title="Rename document"
                        aria-label="Rename document"
                        className="p-1 text-slate-400 hover:text-indigo-900 rounded cursor-pointer shrink-0"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="shrink-0">{renderStatusBadge(selectedDoc.analysis_status)}</div>
              </div>

              {/* QUICK FILE ACTIONS: PREVIEW / DOWNLOAD / CATEGORY */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[#FAF8F5] p-3 rounded-2xl border border-[#E8E2D5]">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => handlePreview(selectedDoc)}
                    disabled={isLoadingPreview}
                    className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 text-slate-800 border border-[#E8E2D5] font-bold text-xs px-3 py-1.5 rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    <Eye className="w-3.5 h-3.5 text-indigo-900" />
                    <span>{isLoadingPreview ? 'Opening...' : 'Preview'}</span>
                  </button>
                  <button
                    onClick={() => handleDownload(selectedDoc)}
                    disabled={isDownloadingId === selectedDoc.id}
                    className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 text-slate-800 border border-[#E8E2D5] font-bold text-xs px-3 py-1.5 rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-900" />
                    <span>{isDownloadingId === selectedDoc.id ? 'Downloading...' : 'Download'}</span>
                  </button>
                </div>

                <label className="flex items-center gap-1.5 text-xs">
                  <span className="font-bold text-slate-500 text-[10px] uppercase">Category:</span>
                  <select
                    value={selectedDoc.category || 'PERSONAL'}
                    disabled={isUpdatingDoc}
                    onChange={(e) => handleCategoryChange(selectedDoc.id, e.target.value as DocumentCategory)}
                    className="bg-white border border-[#E8E2D5] rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-800 cursor-pointer disabled:opacity-50"
                  >
                    {CATEGORY_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              {actionMessage && (
                <div className={`text-xs font-bold p-3 rounded-xl border flex items-center gap-2 ${
                  actionMessage.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}>
                  {actionMessage.type === 'success' ? <FileCheck2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
                  <span>{actionMessage.text}</span>
                </div>
              )}

              {/* DOCUMENT INTELLIGENCE STATE */}
              {selectedDoc.analysis_status === 'ANALYZED' && analysis ? (
                <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 text-xs space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-extrabold text-emerald-900 flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4" />
                      <span>Document Intelligence Analysis Complete</span>
                    </div>
                    <button
                      onClick={() => setShowDetailedAnalysis(v => !v)}
                      className="text-[11px] font-bold text-emerald-800 hover:text-emerald-950 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>{showDetailedAnalysis ? 'Hide details' : 'View details'}</span>
                      {showDetailedAnalysis ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  <p className="text-emerald-900 leading-relaxed font-medium">{analysis.summary || selectedDoc.summary}</p>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                      <span className="block text-[10px] font-black uppercase text-slate-500">Document Type</span>
                      <span className="block font-extrabold text-slate-900 mt-0.5">{analysis.documentType || '—'}</span>
                    </div>
                    <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                      <span className="block text-[10px] font-black uppercase text-slate-500">Relevance Score</span>
                      <span className="block font-extrabold text-slate-900 mt-0.5">
                        {typeof analysis.relevanceScore === 'number' ? `${analysis.relevanceScore}/100` : 'Not scored'}
                      </span>
                    </div>
                    <div className="p-2.5 bg-white rounded-xl border border-emerald-100 col-span-2 sm:col-span-1">
                      <span className="block text-[10px] font-black uppercase text-slate-500">Extracted Via</span>
                      <span className="block font-extrabold text-slate-900 mt-0.5">
                        {analysis.extractionEngine || selectedDoc.extraction_engine || '—'}
                        {analysis.pageCount ? ` (${analysis.pageCount}p)` : ''}
                      </span>
                    </div>
                  </div>

                  {analysis.relevanceRationale && (
                    <p className="text-[11px] text-emerald-800 italic">{analysis.relevanceRationale}</p>
                  )}

                  {analysis.privacyWarnings && analysis.privacyWarnings.length > 0 && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 space-y-1">
                      <div className="font-extrabold flex items-center gap-1.5 text-[11px]">
                        <Lock className="w-3.5 h-3.5 text-amber-600" />
                        <span>Privacy Warnings</span>
                      </div>
                      <ul className="list-disc list-inside space-y-0.5 text-[11px] font-medium">
                        {analysis.privacyWarnings.map((w: string, i: number) => <li key={i}>{w}</li>)}
                      </ul>
                    </div>
                  )}

                  {showDetailedAnalysis && (
                    <div className="space-y-3 pt-1">
                      {/* Identity Details */}
                      {idDetails && Object.values(idDetails).some(Boolean) && (
                        <div className="p-3 bg-white rounded-xl border border-emerald-100 space-y-2">
                          <div className="text-[10px] font-black uppercase text-slate-500">Identity Details</div>
                          <div className="grid grid-cols-2 gap-2 text-[11px]">
                            {idDetails.holderName && <div><span className="font-bold text-slate-500">Name:</span> <span className="font-semibold text-slate-900">{idDetails.holderName}</span></div>}
                            {idDetails.idType && <div><span className="font-bold text-slate-500">ID Type:</span> <span className="font-semibold text-slate-900">{idDetails.idType}</span></div>}
                            {idDetails.maskedIdNumber && <div><span className="font-bold text-slate-500">Masked ID:</span> <span className="font-semibold text-slate-900">{idDetails.maskedIdNumber}</span></div>}
                            {idDetails.dateOfBirth && <div><span className="font-bold text-slate-500">DOB:</span> <span className="font-semibold text-slate-900">{idDetails.dateOfBirth}</span></div>}
                            {idDetails.issueDate && <div><span className="font-bold text-slate-500">Issue Date:</span> <span className="font-semibold text-slate-900">{idDetails.issueDate}</span></div>}
                            {idDetails.expiryDate && <div><span className="font-bold text-slate-500">Expiry Date:</span> <span className="font-semibold text-slate-900">{idDetails.expiryDate}</span></div>}
                            {idDetails.issuingAuthority && <div className="col-span-2"><span className="font-bold text-slate-500">Authority:</span> <span className="font-semibold text-slate-900">{idDetails.issuingAuthority}</span></div>}
                          </div>
                        </div>
                      )}

                      {/* Background / Resume Details */}
                      {bgDetails && (bgDetails.personName || bgDetails.education?.length || bgDetails.experience?.length || bgDetails.skills?.length || bgDetails.highlights?.length) && (
                        <div className="p-3 bg-white rounded-xl border border-emerald-100 space-y-2">
                          <div className="text-[10px] font-black uppercase text-slate-500">Personal / Background Details</div>
                          {bgDetails.personName && <div className="text-[11px]"><span className="font-bold text-slate-500">Name:</span> <span className="font-semibold text-slate-900">{bgDetails.personName}</span></div>}
                          {bgDetails.education?.length > 0 && (
                            <div className="text-[11px]">
                              <span className="font-bold text-slate-500 block">Education</span>
                              <ul className="list-disc list-inside text-slate-800 font-medium">{bgDetails.education.map((e: string, i: number) => <li key={i}>{e}</li>)}</ul>
                            </div>
                          )}
                          {bgDetails.experience?.length > 0 && (
                            <div className="text-[11px]">
                              <span className="font-bold text-slate-500 block">Experience</span>
                              <ul className="list-disc list-inside text-slate-800 font-medium">{bgDetails.experience.map((e: string, i: number) => <li key={i}>{e}</li>)}</ul>
                            </div>
                          )}
                          {bgDetails.skills?.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {bgDetails.skills.map((s: string, i: number) => (
                                <span key={i} className="bg-slate-100 text-slate-800 text-[10px] font-bold px-2 py-0.5 rounded-full">{s}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Extracted Legal / Evidence Entities */}
                      {entities && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(entities.parties?.length > 0 || entities.personNames?.length > 0) && (
                            <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                              <span className="block text-[10px] font-black uppercase text-slate-500">Parties / Names</span>
                              <span className="block font-semibold text-slate-900 mt-0.5">
                                {Array.from(new Set([...(entities.parties || []), ...(entities.personNames || [])])).join(', ')}
                              </span>
                            </div>
                          )}
                          {entities.firOrCaseNumbers?.length > 0 && (
                            <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                              <span className="block text-[10px] font-black uppercase text-slate-500">FIR / Case Numbers</span>
                              <span className="block font-semibold text-slate-900 mt-0.5">{entities.firOrCaseNumbers.join(', ')}</span>
                            </div>
                          )}
                          {entities.courtOrPoliceStation && (
                            <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                              <span className="block text-[10px] font-black uppercase text-slate-500">Court / Police Station</span>
                              <span className="block font-semibold text-slate-900 mt-0.5">{entities.courtOrPoliceStation}</span>
                            </div>
                          )}
                          {entities.legalSections?.length > 0 && (
                            <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                              <span className="block text-[10px] font-black uppercase text-slate-500">Legal Provisions</span>
                              <span className="block font-semibold text-slate-900 mt-0.5">{entities.legalSections.join(', ')}</span>
                            </div>
                          )}
                          {entities.importantDates?.length > 0 && (
                            <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                              <span className="block text-[10px] font-black uppercase text-slate-500">Important Dates</span>
                              <span className="block font-semibold text-slate-900 mt-0.5">{entities.importantDates.join(', ')}</span>
                            </div>
                          )}
                          {entities.monetaryAmounts?.length > 0 && (
                            <div className="p-2.5 bg-white rounded-xl border border-emerald-100">
                              <span className="block text-[10px] font-black uppercase text-slate-500">Amounts</span>
                              <span className="block font-semibold text-slate-900 mt-0.5">{entities.monetaryAmounts.join(', ')}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {Array.isArray(analysis.extractedCaseFacts) && analysis.extractedCaseFacts.length > 0 && (
                        <div className="p-3 bg-white rounded-xl border border-emerald-100">
                          <div className="text-[10px] font-black uppercase text-slate-500 mb-1">Key Extracted Facts</div>
                          <ul className="space-y-1">
                            {analysis.extractedCaseFacts.map((fact: string, i: number) => (
                              <li key={i} className="flex items-start space-x-1.5 text-slate-900">
                                <span className="text-emerald-600 mt-0.5">•</span>
                                <span className="font-medium">{fact}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {Array.isArray(analysis.keyObservations) && analysis.keyObservations.length > 0 && (
                        <div className="p-3 bg-white rounded-xl border border-emerald-100">
                          <div className="text-[10px] font-black uppercase text-slate-500 mb-1">Important Observations</div>
                          <ul className="space-y-1">
                            {analysis.keyObservations.map((obs: string, i: number) => (
                              <li key={i} className="flex items-start space-x-1.5 text-slate-800">
                                <span className="text-indigo-500 mt-0.5">•</span>
                                <span className="font-medium">{obs}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {entities?.missingInformation?.length > 0 && (
                        <div className="p-3 bg-white rounded-xl border border-emerald-100">
                          <div className="text-[10px] font-black uppercase text-slate-500 mb-1">Missing / Unclear Information</div>
                          <ul className="list-disc list-inside space-y-0.5 text-slate-700 font-medium">
                            {entities.missingInformation.map((m: string, i: number) => <li key={i}>{m}</li>)}
                          </ul>
                        </div>
                      )}

                      {analysis.potentialRelevance && (
                        <div className="text-[11px] text-emerald-900">
                          <span className="font-black uppercase text-[10px] text-slate-500 mr-1.5">Case Relevance:</span>
                          <span className="font-medium">{analysis.potentialRelevance}</span>
                        </div>
                      )}

                      {analysis.modelUsed && (
                        <div className="text-[10px] text-emerald-700/80 font-semibold pt-1">
                          Analyzed with {analysis.modelUsed}
                          {analysis.analyzedAt ? ` • ${formatDate(analysis.analyzedAt)}` : ''}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : selectedDoc.analysis_status === 'FAILED' ? (
                <div className="p-4 bg-rose-50 rounded-2xl border border-rose-200 text-xs space-y-1.5">
                  <div className="font-extrabold text-rose-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    <span>Document Analysis Failed</span>
                  </div>
                  <p className="text-rose-800 leading-relaxed font-medium">
                    {analysis?.errorReason || selectedDoc.summary || 'Analysis did not succeed. Click Analyze Document to retry.'}
                  </p>
                </div>
              ) : selectedDoc.analysis_status === 'REVIEW REQUIRED' ? (
                <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 text-xs">
                  <div className="font-bold text-amber-900 flex items-center gap-1.5 mb-1">
                    <ShieldAlert className="w-4 h-4" />
                    <span>Review Required</span>
                  </div>
                  <p className="text-amber-800 leading-relaxed font-medium">
                    {selectedDoc.summary || 'This document needs manual review before it can contribute to your case analysis.'}
                  </p>
                </div>
              ) : (
                <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 text-xs">
                  <div className="font-bold text-amber-900 mb-1">Stored — Ready to Analyze</div>
                  <p className="text-amber-800 leading-relaxed font-medium">
                    This document is stored securely in your vault. Click &ldquo;Analyze Document&rdquo; below to extract text and run Groq Document Intelligence.
                  </p>
                </div>
              )}

              {/* DOCUMENT METADATA */}
              <div className="space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">Document Details</h4>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-[#FAF8F5] rounded-xl border border-[#E8E2D5] space-y-1">
                    <span className="font-extrabold text-slate-900 block text-[11px]">Filename</span>
                    <span className="text-slate-600 block font-medium break-all">{selectedDoc.name}</span>
                  </div>
                  <div className="p-3 bg-[#FAF8F5] rounded-xl border border-[#E8E2D5] space-y-1">
                    <span className="font-extrabold text-slate-900 block text-[11px]">Category</span>
                    <span className="text-slate-600 block font-medium">{CATEGORY_LABEL[selectedDoc.category] || selectedDoc.category}</span>
                  </div>
                  <div className="p-3 bg-[#FAF8F5] rounded-xl border border-[#E8E2D5] space-y-1">
                    <span className="font-extrabold text-slate-900 block text-[11px]">File Size</span>
                    <span className="text-slate-600 block font-medium">{selectedDoc.size}</span>
                  </div>
                  <div className="p-3 bg-[#FAF8F5] rounded-xl border border-[#E8E2D5] space-y-1">
                    <span className="font-extrabold text-slate-900 block text-[11px]">File Type</span>
                    <span className="text-slate-600 block font-medium">{selectedDoc.type}</span>
                  </div>
                  <div className="p-3 bg-[#FAF8F5] rounded-xl border border-[#E8E2D5] space-y-1">
                    <span className="font-extrabold text-slate-900 block text-[11px]">Uploaded</span>
                    <span className="text-slate-600 block font-medium">{formatDate(selectedDoc.upload_date || selectedDoc.created_at)}</span>
                  </div>
                  <div className="p-3 bg-[#FAF8F5] rounded-xl border border-[#E8E2D5] space-y-1">
                    <span className="font-extrabold text-slate-900 block text-[11px]">Text Extraction</span>
                    <span className="text-slate-600 block font-medium">
                      {selectedDoc.has_extracted_text
                        ? `${selectedDoc.text_length} chars (${selectedDoc.extraction_engine || 'extracted'})`
                        : selectedDoc.extraction_status || 'Not extracted yet'}
                    </span>
                  </div>
                </div>
              </div>

              {/* ANALYZE FEEDBACK */}
              {analyzeError && (
                <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 p-3 rounded-xl flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span className="flex-1">{analyzeError}</span>
                </div>
              )}

              {analyzeSuccess && (
                <div className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 p-3 rounded-xl flex items-center space-x-2">
                  <FileCheck2 className="w-4 h-4 shrink-0" />
                  <span>{analyzeSuccess}</span>
                </div>
              )}

              {/* ACTION BUTTONS */}
              <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <button
                  onClick={() => setAskDoc(selectedDoc)}
                  className="flex items-center space-x-1.5 bg-indigo-950 hover:bg-indigo-900 text-amber-400 font-extrabold text-xs px-4 py-2.5 rounded-xl transition-smooth cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Ask NYAYAI About This Document</span>
                </button>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => handleAnalyze(selectedDoc.id, selectedDoc.analysis_status === 'ANALYZED' || selectedDoc.analysis_status === 'FAILED')}
                    disabled={analyzingDocId !== null}
                    className="flex items-center space-x-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs px-4 py-2.5 rounded-xl shadow-sm transition-smooth cursor-pointer disabled:opacity-50"
                  >
                    {analyzingDocId === selectedDoc.id ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Analyzing...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>
                          {selectedDoc.analysis_status === 'ANALYZED'
                            ? 'Re-analyze'
                            : selectedDoc.analysis_status === 'FAILED'
                            ? 'Retry Analysis'
                            : 'Analyze Document'}
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    onClick={() => setShowDeleteConfirm(selectedDoc)}
                    className="flex items-center space-x-1.5 bg-rose-50 hover:bg-rose-100 text-rose-800 font-bold text-xs px-3.5 py-2.5 rounded-xl border border-rose-200 transition-smooth cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-3xl border border-[#EFEBE1] shadow-card p-12 text-center space-y-3">
              <FileText className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-xs font-bold text-slate-600">Select a document from your vault to view details.</p>
            </div>
          )}
        </div>
      </div>

      {/* PREVIEW MODAL */}
      {previewDoc && (
        <div
          className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) setPreviewDoc(null); }}
        >
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-4xl h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 bg-[#0B1024] text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold truncate">{previewDoc.doc.name}</h3>
                <p className="text-[11px] text-slate-300">{previewDoc.doc.size} • {previewDoc.contentType}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleDownload(previewDoc.doc)}
                  className="bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold px-3 py-1.5 rounded-xl inline-flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
                <button
                  onClick={() => setPreviewDoc(null)}
                  aria-label="Close preview"
                  className="p-2 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 bg-slate-100 flex items-center justify-center overflow-auto p-2">
              {previewDoc.contentType.includes('pdf') ? (
                <iframe
                  src={previewDoc.url}
                  title={previewDoc.doc.name}
                  className="w-full h-full rounded-xl bg-white"
                />
              ) : (
                <img
                  src={previewDoc.url}
                  alt={previewDoc.doc.name}
                  className="max-w-full max-h-full object-contain rounded-xl shadow"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* ASK NYAYAI MODAL */}
      {askDoc && (
        <DocumentAskModal
          document={askDoc}
          onClose={() => setAskDoc(null)}
        />
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {showDeleteConfirm && (
        <div
          className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-sm w-full p-6 space-y-4">
            <div className="space-y-2 text-center">
              <div className="w-12 h-12 rounded-full bg-rose-100 flex items-center justify-center mx-auto">
                <Trash2 className="w-6 h-6 text-rose-700" />
              </div>
              <h3 className="text-base font-extrabold text-slate-950">Delete Document?</h3>
              <p className="text-xs text-slate-600 font-medium break-words">
                This will permanently remove <span className="font-bold text-slate-900">&ldquo;{showDeleteConfirm.name}&rdquo;</span>, its stored file, extracted text, AI analysis, and chat history. This action cannot be undone.
              </p>
            </div>
            <div className="flex items-center space-x-3">
              <button
                onClick={() => setShowDeleteConfirm(null)}
                disabled={isDeleting}
                className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs py-2.5 rounded-xl transition-smooth cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDelete(showDeleteConfirm)}
                disabled={isDeleting}
                className="flex-1 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs py-2.5 rounded-xl transition-smooth cursor-pointer disabled:opacity-50"
              >
                {isDeleting ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
