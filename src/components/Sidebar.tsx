import { LayoutGrid, Network, AlertCircle, Settings, LogOut, User as UserIcon } from "lucide-react";
import { type User } from "@supabase/supabase-js";

export type NavItem = "dashboard" | "analyses" | "issues" | "settings";

interface SidebarProps {
  activeNav: NavItem;
  onNavigate: (nav: NavItem) => void;
  user: User | null;
  onAuthClick: () => void;
  onSignOut: () => void;
}

export default function Sidebar({ activeNav, onNavigate, user, onAuthClick, onSignOut }: SidebarProps) {
  const userName = user?.user_metadata?.full_name || user?.email?.split("@")[0] || "Developer";

  return (
    <aside className="w-64 shrink-0 bg-[#0c1319] border-r border-[#1a2634] text-[#dce8f5] flex flex-col justify-between py-6 px-4 select-none">
      <div>
        {/* Logo */}
        <div className="flex items-center gap-3 px-3 mb-8 cursor-pointer" onClick={() => onNavigate("dashboard")}>
          <div className="w-8 h-8 rounded-lg bg-[#25d5c2]/20 border border-[#25d5c2]/50 flex items-center justify-center text-[#25d5c2] font-mono font-bold text-base">
            {"{}"}
          </div>
          <span className="font-mono text-xl font-bold tracking-tight text-white">CodeMap</span>
        </div>

        {/* Nav Items */}
        <nav className="space-y-1.5 font-mono text-sm">
          <button
            onClick={() => onNavigate("dashboard")}
            className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl transition ${
              activeNav === "dashboard"
                ? "bg-[#25d5c2]/15 text-[#25d5c2] border border-[#25d5c2]/30 font-semibold"
                : "text-[#8ea1b8] hover:bg-white/5 hover:text-white"
            }`}
          >
            <LayoutGrid className="w-4 h-4 shrink-0" />
            Dashboard
          </button>

          <button
            onClick={() => onNavigate("analyses")}
            className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl transition ${
              activeNav === "analyses"
                ? "bg-[#25d5c2]/15 text-[#25d5c2] border border-[#25d5c2]/30 font-semibold"
                : "text-[#8ea1b8] hover:bg-white/5 hover:text-white"
            }`}
          >
            <Network className="w-4 h-4 shrink-0" />
            Analyses
          </button>

          <button
            onClick={() => onNavigate("issues")}
            className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl transition ${
              activeNav === "issues"
                ? "bg-[#25d5c2]/15 text-[#25d5c2] border border-[#25d5c2]/30 font-semibold"
                : "text-[#8ea1b8] hover:bg-white/5 hover:text-white"
            }`}
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            Issues
          </button>

          <button
            onClick={() => onNavigate("settings")}
            className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl transition ${
              activeNav === "settings"
                ? "bg-[#25d5c2]/15 text-[#25d5c2] border border-[#25d5c2]/30 font-semibold"
                : "text-[#8ea1b8] hover:bg-white/5 hover:text-white"
            }`}
          >
            <Settings className="w-4 h-4 shrink-0" />
            Settings
          </button>
        </nav>
      </div>

      {/* Bottom User Section */}
      <div className="pt-4 border-t border-[#1a2634]">
        {user ? (
          <div className="flex items-center justify-between p-2 rounded-xl bg-white/5 border border-white/10">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#25d5c2]/20 border border-[#25d5c2]/40 flex items-center justify-center text-[#25d5c2] font-mono font-bold text-sm shrink-0">
                {userName.charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0">
                <p className="font-mono text-xs font-semibold text-white truncate">{userName}</p>
                <span className="inline-block text-[10px] font-mono text-[#25d5c2] uppercase tracking-wider font-bold">
                  PRO DEVELOPER
                </span>
              </div>
            </div>
            <button
              onClick={onSignOut}
              title="Sign out"
              className="p-1.5 text-[#8ea1b8] hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <button
            onClick={onAuthClick}
            className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#25d5c2]/15 hover:bg-[#25d5c2]/25 text-[#25d5c2] border border-[#25d5c2]/30 font-mono text-xs font-semibold transition"
          >
            <UserIcon className="w-4 h-4" />
            Sign In / Sign Up
          </button>
        )}
      </div>
    </aside>
  );
}
