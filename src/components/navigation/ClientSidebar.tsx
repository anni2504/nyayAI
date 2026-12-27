import React, { useState } from 'react';
import { Home, FolderKanban, Sparkles, FileText, Search, Bookmark, Calendar, Settings, Scale, Headphones, ArrowRight, ArrowUpRight, X, Mail } from 'lucide-react';

interface ClientSidebarProps {
  currentPath: string;
}

export const ClientSidebar: React.FC<ClientSidebarProps> = ({ currentPath }) => {
  const [showSupportModal, setShowSupportModal] = useState(false);

  const navItems = [
    { label: 'Home', path: '#/client', icon: Home },
    { label: 'My Cases', path: '#/client/cases', icon: FolderKanban },
    { label: 'AI Assistant', path: '#/client/copilot', icon: Sparkles },
    { label: 'Documents', path: '#/client/documents', icon: FileText },
    { label: 'Find an Advocate', path: '#/client/advocates', icon: Search },
    { label: 'Saved Advocates', path: '#/client/saved-advocates', icon: Bookmark },
    { label: 'Consultations', path: '#/client/bookings', icon: Calendar },
    { label: 'Legal Research', path: '#/client/legal-research', icon: Scale },
    { label: 'Legal Corpus', path: '#/client/legal-corpus', icon: FolderKanban },
    { label: 'Settings', path: '#/client/settings', icon: Settings },
  ];

  return (
    <aside className="w-64 bg-[#0B1024] text-white border-r border-white/10 flex flex-col justify-between shrink-0 h-full z-20 py-6 px-4 overflow-y-auto">
      
      {/* BRAND & NAVIGATION SECTION */}
      <div className="space-y-6">
        
        {/* OFFICIAL LOGO WITH LIGHT & GOLD TONES FOR DARK SIDEBAR */}
        <div className="px-2 pt-2 pb-3">
          <a href="#/" className="flex items-center select-none group">
            <img
              src="/assets/nyayai-logo-light.png"
              alt="NYAYAI - Justice, Made Clear"
              className="h-16 sm:h-20 w-auto max-w-[180px] object-contain transition-transform duration-200 group-hover:scale-[1.03]"
            />
          </a>
        </div>

        {/* FEATURED CTA: AI LEGAL COPILOT */}
        <a
          href="#/client/copilot"
          className="block p-3.5 bg-white/5 hover:bg-white/10 rounded-2xl border border-[#D7B47A]/30 transition-all duration-200 group"
        >
          <div className="flex items-start justify-between">
            <div className="flex items-center space-x-2.5">
              <div className="w-7 h-7 rounded-lg bg-[#FAF6EE] text-[#0B1024] flex items-center justify-center font-bold shadow-2xs">
                <Sparkles className="w-3.5 h-3.5 text-[#0B1024]" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-white group-hover:text-[#D89947] transition-colors leading-tight">
                  AI Legal Assistant
                </h4>
                <p className="text-[10px] text-slate-400 mt-0.5 font-normal">
                  Ask. Analyze. Act.
                </p>
              </div>
            </div>
            <ArrowUpRight className="w-3.5 h-3.5 text-[#D89947] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform shrink-0" />
          </div>
        </a>

        {/* WORKSPACE NAV LABEL */}
        <div className="px-3 text-[10px] font-bold tracking-[0.2em] uppercase text-slate-400 font-sans">
          CLIENT WORKSPACE
        </div>

        {/* NAV ITEMS */}
        <nav className="space-y-1">
          {navItems.map((item, idx) => {
            const isActive = currentPath === item.path || (item.path === '#/client' && currentPath === '#/client');
            const Icon = item.icon;
            return (
              <a
                key={idx}
                href={item.path}
                className={`flex items-center justify-between px-3.5 py-3 rounded-xl text-xs font-semibold transition-all duration-150 ${
                  isActive
                    ? 'bg-white/10 text-white shadow-xs'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <div className="flex items-center space-x-3">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-[#D89947]' : 'text-slate-400'}`} />
                  <span className={isActive ? 'text-[#D89947] font-bold' : ''}>{item.label}</span>
                </div>
              </a>
            );
          })}
        </nav>

      </div>

      {/* SUPPORT BOX & BOTTOM FOOTER */}
      <div className="space-y-5 pt-6">
        
        {/* NEED SUPPORT CARD */}
        <div className="p-4 bg-white/5 rounded-2xl border border-white/10 space-y-2.5">
          <div className="w-8 h-8 rounded-full bg-white/10 border border-white/15 flex items-center justify-center text-[#D89947]">
            <Headphones className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-white">Need Support?</h4>
            <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
              Our team is here to help.
            </p>
          </div>
          <button
            onClick={() => setShowSupportModal(true)}
            className="text-xs font-bold text-[#D89947] hover:text-amber-300 inline-flex items-center space-x-1 pt-0.5 cursor-pointer"
          >
            <span>Contact Support</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* BOTTOM SLOGAN */}
        <div className="px-2 space-y-1 pb-1">
          <div className="w-6 h-[1.5px] bg-[#C88A32]/60" />
          <span className="text-[8px] font-bold tracking-[0.2em] text-[#C88A32] uppercase font-sans block">
            A MORE ACCESSIBLE JUSTICE SYSTEM
          </span>
        </div>

      </div>

      {showSupportModal && (
        <div
          className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) setShowSupportModal(false); }}
        >
          <div className="bg-white text-slate-900 rounded-3xl border border-[#E8E2D5] shadow-2xl max-w-sm w-full p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-950">NYAYAI Support</h3>
                <p className="text-xs text-slate-600 mt-0.5">We&apos;re here to help with your account or documents.</p>
              </div>
              <button
                onClick={() => setShowSupportModal(false)}
                aria-label="Close support dialog"
                className="p-1.5 text-slate-400 hover:text-slate-800 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#E8E2D5] space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900">
                <Mail className="w-4 h-4 text-amber-600" />
                <span>support@nyayai.in</span>
              </div>
              <p className="text-slate-600 font-medium">
                For legal questions about your active case, use the AI Legal Assistant or book a consultation with a verified advocate.
              </p>
            </div>
            <div className="flex gap-2">
              <a
                href="#/client/copilot"
                onClick={() => setShowSupportModal(false)}
                className="flex-1 text-center bg-slate-950 hover:bg-slate-900 text-amber-400 font-bold text-xs py-2.5 rounded-xl"
              >
                Open AI Assistant
              </a>
              <button
                onClick={() => setShowSupportModal(false)}
                className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs py-2.5 rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

    </aside>
  );
};
