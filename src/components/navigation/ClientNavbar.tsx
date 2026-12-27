import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { Plus, Bell, ChevronDown, LogOut, Settings, FolderKanban, FileText } from 'lucide-react';
import { useCaseContext } from '../../context/CaseContext';
import { fetchClientDocuments } from '../../services/api';

interface NoticeItem {
  id: string;
  title: string;
  detail: string;
  href: string;
}

export const ClientNavbar: React.FC = () => {
  const { user, logout } = useAuth();
  const { startNewCase } = useCaseContext();

  const [showNotifs, setShowNotifs] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setShowNotifs(false);
        setShowProfileMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const loadNotices = async () => {
    try {
      const res = await fetchClientDocuments();
      const recent = (res.documents || []).slice(0, 4).map(d => ({
        id: d.id,
        title: d.analysis_status === 'ANALYZED' ? 'Analysis ready' : d.analysis_status === 'FAILED' ? 'Analysis failed' : 'Document stored',
        detail: d.name,
        href: '#/client/documents'
      }));
      setNotices(recent);
    } catch {
      setNotices([]);
    }
  };

  return (
    <header ref={navRef} className="sticky top-0 z-30 bg-[#F8F5EE]/95 backdrop-blur-md border-b border-[#0B1024]/8 py-3 px-6">
      <div className="flex items-center justify-between">
        {/* LEFT SECTION TITLE */}
        <div className="text-[11px] font-bold tracking-[0.2em] uppercase text-[#4F586B] font-sans">
          CLIENT PORTAL
        </div>

        {/* RIGHT TOP ACTIONS & PROFILE */}
        <div className="flex items-center space-x-4">
          {/* START NEW CASE BUTTON */}
          <button
            onClick={() => {
              window.location.hash = '#/client/copilot';
              startNewCase();
            }}
            className="inline-flex items-center space-x-1.5 bg-[#D89947] hover:bg-[#C58838] text-[#0B1024] font-bold text-xs sm:text-sm px-4 py-2.5 rounded-xl shadow-xs transition-all duration-150 cursor-pointer"
          >
            <Plus className="w-4 h-4 text-[#0B1024]" />
            <span>Start New Case</span>
          </button>

          {/* NOTIFICATION BELL */}
          <div className="relative">
            <button
              onClick={() => {
                const next = !showNotifs;
                setShowNotifs(next);
                setShowProfileMenu(false);
                if (next) loadNotices();
              }}
              aria-label="Notifications"
              className="relative w-9 h-9 rounded-full bg-white border border-[#0B1024]/10 flex items-center justify-center text-[#0B1024] hover:bg-[#F4EFE6] transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4 text-[#0B1024]" />
              {notices.length > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#C88A32] ring-2 ring-white" />
              )}
            </button>

            {showNotifs && (
              <div className="absolute right-0 mt-2 w-72 bg-white rounded-2xl border border-[#E8E2D5] shadow-xl p-3 space-y-2 z-40">
                <div className="text-[11px] font-black uppercase tracking-wider text-slate-500 px-2">Recent Activity</div>
                {notices.length === 0 ? (
                  <p className="text-xs text-slate-500 px-2 py-3 font-medium">No recent notifications yet.</p>
                ) : (
                  notices.map(n => (
                    <a
                      key={n.id}
                      href={n.href}
                      onClick={() => setShowNotifs(false)}
                      className="block px-2.5 py-2 rounded-xl hover:bg-[#FAF8F5] transition-colors"
                    >
                      <div className="text-xs font-bold text-slate-900">{n.title}</div>
                      <div className="text-[11px] text-slate-500 truncate">{n.detail}</div>
                    </a>
                  ))
                )}
              </div>
            )}
          </div>

          {/* USER PROFILE DROPDOWN */}
          <div className="relative flex items-center space-x-2 border-l border-[#0B1024]/10 pl-4">
            <button
              onClick={() => {
                setShowProfileMenu(v => !v);
                setShowNotifs(false);
              }}
              className="flex items-center space-x-2 cursor-pointer rounded-xl px-1.5 py-1 hover:bg-[#F4EFE6] transition-colors"
            >
              <img
                src={user?.avatar || "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80"}
                alt={user?.name || "Client"}
                className="w-9 h-9 rounded-full object-cover ring-1 ring-[#0B1024]/15"
              />
              <div className="hidden sm:flex flex-col text-left">
                <div className="flex items-center space-x-1">
                  <span className="text-xs font-bold text-[#0B1024]">{user?.name || 'Client'}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-[#4F586B]" />
                </div>
                <span className="text-[10px] font-medium text-[#4F586B]">Client Account</span>
              </div>
            </button>

            {showProfileMenu && (
              <div className="absolute right-0 top-full mt-2 w-52 bg-white rounded-2xl border border-[#E8E2D5] shadow-xl p-2 space-y-1 z-40">
                <a href="#/client/cases" onClick={() => setShowProfileMenu(false)} className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-[#FAF8F5] rounded-xl">
                  <FolderKanban className="w-3.5 h-3.5 text-slate-500" />
                  <span>My Cases</span>
                </a>
                <a href="#/client/documents" onClick={() => setShowProfileMenu(false)} className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-[#FAF8F5] rounded-xl">
                  <FileText className="w-3.5 h-3.5 text-slate-500" />
                  <span>Document Vault</span>
                </a>
                <a href="#/client/settings" onClick={() => setShowProfileMenu(false)} className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-[#FAF8F5] rounded-xl">
                  <Settings className="w-3.5 h-3.5 text-slate-500" />
                  <span>Settings</span>
                </a>
                <button
                  onClick={() => { setShowProfileMenu(false); logout(); }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 rounded-xl cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            )}

            <button
              onClick={logout}
              className="p-2 text-[#4F586B] hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors ml-1 cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
