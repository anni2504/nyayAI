import React, { useState, useEffect, useRef } from 'react';
import {
  X, Sparkles, Send, RefreshCw, Trash2, AlertTriangle, FileText, BookOpen
} from 'lucide-react';
import {
  fetchDocumentMessagesApi,
  askDocumentQuestionApi,
  clearDocumentMessagesApi,
  type DocumentRecord,
  type DocumentChatMessage
} from '../../services/api';

interface DocumentAskModalProps {
  document: DocumentRecord;
  onClose: () => void;
}

function getSuggestedQuestions(doc: DocumentRecord): string[] {
  const fromAnalysis = doc.analysis?.suggestedQuestions;
  if (Array.isArray(fromAnalysis) && fromAnalysis.length > 0) {
    return fromAnalysis.slice(0, 6);
  }
  const cat = (doc.category || '').toUpperCase();
  const type = (doc.document_type || doc.name || '').toLowerCase();
  if (cat === 'IDENTITY') {
    return [
      'What type of identity document is this?',
      'What name and issuing authority appear on it?',
      'What issue or expiry dates are mentioned?',
      'What sensitive information should I keep private?'
    ];
  }
  if (cat === 'PERSONAL' || /resume|cv|biodata/.test(type)) {
    return [
      'Summarize this document.',
      'What is the educational qualification mentioned?',
      'Summarize the work experience or background.',
      'What key skills or dates are listed?'
    ];
  }
  if (cat === 'SUPPORTING_EVIDENCE') {
    return [
      'Summarize this evidence document.',
      'What important dates and amounts are mentioned?',
      'Which parties are referenced?',
      'What information appears missing or unclear?'
    ];
  }
  return [
    'Summarize this document.',
    'Extract all important dates and deadlines.',
    'Identify the parties involved.',
    'Explain the key legal provisions or clauses.',
    'What information is missing or unclear?'
  ];
}

export const DocumentAskModal: React.FC<DocumentAskModalProps> = ({ document: doc, onClose }) => {
  const [messages, setMessages] = useState<DocumentChatMessage[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(true);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const suggested = getSuggestedQuestions(doc);

  useEffect(() => {
    let active = true;
    setIsLoadingHistory(true);
    setError(null);
    fetchDocumentMessagesApi(doc.id)
      .then(res => {
        if (active) setMessages(res.messages || []);
      })
      .catch(err => {
        if (active) setError(err.message || 'Could not load conversation history.');
      })
      .finally(() => {
        if (active) setIsLoadingHistory(false);
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      active = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [doc.id, onClose]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  const sendQuestion = async (questionText?: string) => {
    const q = (questionText ?? input).trim();
    if (!q || isSending) return;
    setError(null);
    setIsSending(true);
    if (!questionText) setInput('');

    // Optimistic local echo so UI responds immediately while Groq runs.
    const tempId = `temp-${Date.now()}`;
    setMessages(prev => [
      ...prev,
      { id: tempId, docId: doc.id, role: 'user', content: q, citations: [], createdAt: new Date().toISOString() }
    ]);

    try {
      const res = await askDocumentQuestionApi(doc.id, q);
      setMessages(res.messages || []);
    } catch (err: any) {
      setMessages(prev => prev.filter(m => m.id !== tempId));
      setError(err.message || 'Failed to get an answer for this document.');
      if (!questionText) setInput(q);
    } finally {
      setIsSending(false);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  };

  const handleClear = async () => {
    if (isClearing || messages.length === 0) return;
    setIsClearing(true);
    setError(null);
    try {
      await clearDocumentMessagesApi(doc.id);
      setMessages([]);
    } catch (err: any) {
      setError(err.message || 'Failed to clear conversation.');
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-slate-950/65 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Ask NYAYAI about ${doc.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full max-w-2xl h-[82vh] max-h-[720px] rounded-3xl border border-[#E8E2D5] shadow-2xl flex flex-col overflow-hidden">
        {/* HEADER */}
        <div className="bg-[#0B1024] text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-400/20 border border-amber-400/40 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-extrabold truncate">Ask NYAYAI About This Document</h3>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-300 mt-0.5 truncate">
                <FileText className="w-3 h-3 shrink-0 text-amber-400" />
                <span className="truncate font-semibold">{doc.name}</span>
                <span className="text-slate-500">•</span>
                <span className="shrink-0 uppercase text-[10px] font-bold text-amber-300">{doc.category}</span>
                {doc.page_count ? (
                  <>
                    <span className="text-slate-500">•</span>
                    <span className="shrink-0">{doc.page_count}p</span>
                  </>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {messages.length > 0 && (
              <button
                onClick={handleClear}
                disabled={isClearing}
                title="Clear conversation"
                className="p-2 rounded-xl text-slate-300 hover:text-rose-300 hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Close document chat"
              className="p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* GROUNDING NOTE */}
        <div className="bg-amber-50 border-b border-amber-200/70 px-5 py-2 text-[11px] text-amber-900 font-medium flex items-center gap-2 shrink-0">
          <BookOpen className="w-3.5 h-3.5 shrink-0 text-amber-600" />
          <span>Answers are grounded strictly in this uploaded document&apos;s extracted text and saved analysis.</span>
        </div>

        {/* CHAT BODY */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 bg-[#FAF8F5]">
          {isLoadingHistory ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-500 font-semibold gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Loading conversation...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="space-y-4 py-4">
              <div className="text-center space-y-1.5 max-w-md mx-auto">
                <p className="text-sm font-extrabold text-slate-900">Ask anything inside &ldquo;{doc.name}&rdquo;</p>
                <p className="text-xs text-slate-600 font-medium">
                  NYAYAI reads the actual extracted text of this file and will clearly tell you if information is not present.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                {suggested.map((q, i) => (
                  <button
                    key={i}
                    onClick={() => sendQuestion(q)}
                    disabled={isSending}
                    className="text-left p-3 rounded-xl bg-white border border-[#E8E2D5] hover:border-indigo-900/40 hover:bg-indigo-50/40 text-xs font-semibold text-slate-800 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed space-y-1.5 shadow-2xs ${
                      m.role === 'user'
                        ? 'bg-[#0B1024] text-white font-medium'
                        : 'bg-white border border-[#E8E2D5] text-slate-800 font-medium'
                    }`}
                  >
                    {m.role === 'assistant' && (
                      <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-indigo-900">
                        <Sparkles className="w-3 h-3 text-amber-500" />
                        <span>NYAYAI Document Assistant</span>
                      </div>
                    )}
                    <div className="whitespace-pre-wrap">{m.content}</div>
                    {m.role === 'assistant' && Array.isArray(m.citations) && m.citations.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100">
                        {m.citations.map((c, ci) => (
                          <span
                            key={ci}
                            className="text-[10px] font-bold bg-indigo-50 text-indigo-900 border border-indigo-100 px-2 py-0.5 rounded-full"
                          >
                            {c}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {isSending && (
                <div className="flex justify-start">
                  <div className="bg-white border border-[#E8E2D5] rounded-2xl px-4 py-3 text-xs text-slate-600 font-semibold flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-500" />
                    <span>Reading document context & generating answer...</span>
                  </div>
                </div>
              )}

              {/* Quick follow-up chips */}
              {!isSending && messages.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-2">
                  {suggested.slice(0, 3).map((q, i) => (
                    <button
                      key={i}
                      onClick={() => sendQuestion(q)}
                      className="text-[11px] font-semibold bg-white border border-[#E8E2D5] hover:border-indigo-900/40 text-slate-700 px-2.5 py-1 rounded-full cursor-pointer transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          <div ref={endRef} />
        </div>

        {/* ERROR */}
        {error && (
          <div className="mx-5 mt-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="flex-1">{error}</span>
          </div>
        )}

        {/* INPUT BAR */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendQuestion();
          }}
          className="p-4 bg-white border-t border-[#E8E2D5] flex items-center gap-2 shrink-0"
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a question about this document..."
            disabled={isSending}
            className="flex-1 bg-[#FAF8F5] text-xs text-slate-900 px-4 py-3 rounded-xl border border-[#E8E2D5] focus:outline-none focus:ring-2 focus:ring-indigo-900/20 font-medium disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!input.trim() || isSending}
            className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs px-4 py-3 rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </form>
      </div>
    </div>
  );
};
