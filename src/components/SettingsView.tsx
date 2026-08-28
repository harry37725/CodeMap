import { useState, useEffect, useCallback } from "react";
import { type User } from "@supabase/supabase-js";
import { Key, Check, Trash2, Loader2, AlertCircle, Lock, ShieldCheck, User as UserIcon } from "lucide-react";
import {
  fetchUserGithubToken,
  saveUserGithubToken,
  deleteUserGithubToken,
  getGitHubUser,
  type GitHubUser,
} from "@/lib/supabase";

interface SettingsViewProps {
  user: User | null;
  onSignOut: () => void;
  onRequireAuth: () => void;
}

export default function SettingsView({ user, onSignOut, onRequireAuth }: SettingsViewProps) {
  const [tokenInput, setTokenInput] = useState("");
  const [hasStoredToken, setHasStoredToken] = useState(false);
  const [githubUser, setGithubUser] = useState<GitHubUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadToken = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const stored = await fetchUserGithubToken(user.id);
      if (stored) {
        setHasStoredToken(true);
        setTokenInput(stored);
        try {
          const ghUser = await getGitHubUser(stored);
          setGithubUser(ghUser);
        } catch {
          // Token stored but might be invalid or expired
        }
      }
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadToken();
  }, [loadToken]);

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!tokenInput.trim()) return;

    setError(null);
    setSuccessMsg(null);
    setSaving(true);

    try {
      const ghUser = await getGitHubUser(tokenInput.trim());
      await saveUserGithubToken(user.id, tokenInput.trim());
      setGithubUser(ghUser);
      setHasStoredToken(true);
      setSuccessMsg(`Token saved successfully! Authenticated as @${ghUser.login}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save token");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteToken = async () => {
    if (!user) return;
    setError(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await deleteUserGithubToken(user.id);
      setTokenInput("");
      setHasStoredToken(false);
      setGithubUser(null);
      setSuccessMsg("GitHub token removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete token");
    } finally {
      setSaving(false);
    }
  };

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
        <Lock className="w-12 h-12 text-[#25d5c2]" />
        <h2 className="text-xl font-bold text-white font-mono">Sign In Required</h2>
        <p className="text-sm text-[#8ea1b8] max-w-md">
          Sign in or create an account to store your GitHub Personal Access Token and manage session settings.
        </p>
        <button
          onClick={onRequireAuth}
          className="mt-2 px-6 py-3 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-semibold text-sm font-mono transition shadow-lg shadow-[#25d5c2]/10"
        >
          Sign In / Sign Up
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-8 py-6">
      <div>
        <h1 className="text-2xl font-bold text-white font-mono tracking-tight mb-2">Account & Settings</h1>
        <p className="text-sm text-[#8ea1b8]">Manage your profile and encrypted GitHub credentials.</p>
      </div>

      {error && (
        <div className="flex items-center gap-2 text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl p-4 text-xs font-mono">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && (
        <div className="flex items-center gap-2 text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4 text-xs font-mono">
          <Check className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Account Info Card */}
      <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-[#1a2634] pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#25d5c2]/15 border border-[#25d5c2]/30 flex items-center justify-center text-[#25d5c2]">
              <UserIcon className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-mono text-sm font-semibold text-white">
                {user.user_metadata?.full_name || "Developer Account"}
              </h2>
              <p className="font-mono text-xs text-[#8ea1b8]">{user.email}</p>
            </div>
          </div>
          <button
            onClick={onSignOut}
            className="px-4 py-2 rounded-xl border border-rose-500/30 text-rose-400 hover:bg-rose-500/10 font-mono text-xs transition"
          >
            Sign Out
          </button>
        </div>

        <div className="grid grid-cols-2 gap-4 text-xs font-mono pt-2">
          <div>
            <span className="text-[#526882] block mb-1 uppercase tracking-wider text-[10px]">User ID</span>
            <span className="text-[#8ea1b8] truncate block">{user.id}</span>
          </div>
          <div>
            <span className="text-[#526882] block mb-1 uppercase tracking-wider text-[10px]">Status</span>
            <span className="text-[#25d5c2] font-semibold">Active Member</span>
          </div>
        </div>
      </div>

      {/* GitHub Token Card */}
      <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#25d5c2]/15 border border-[#25d5c2]/30 flex items-center justify-center text-[#25d5c2]">
              <Key className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-mono text-sm font-semibold text-white">GitHub Personal Access Token</h2>
              <p className="font-mono text-xs text-[#8ea1b8]">Used to fork repositories, push fixes, and open PRs.</p>
            </div>
          </div>
          {githubUser && (
            <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-mono">
              <ShieldCheck className="w-3.5 h-3.5" />
              @{githubUser.login}
            </span>
          )}
        </div>

        <form onSubmit={handleSaveToken} className="space-y-4 pt-2">
          <div>
            <label className="block text-xs font-mono text-[#8ea1b8] uppercase tracking-wider mb-2">
              Personal Access Token (repo scope)
            </label>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="ghp_..."
              disabled={loading || saving}
              className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
            />
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={loading || saving || !tokenInput.trim()}
              className="px-5 py-2.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] disabled:opacity-40 text-[#080d12] font-mono text-xs font-semibold flex items-center gap-2 transition"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              {hasStoredToken ? "Update Token" : "Save Token"}
            </button>

            {hasStoredToken && (
              <button
                type="button"
                onClick={handleDeleteToken}
                disabled={saving}
                className="px-4 py-2.5 rounded-xl border border-rose-500/30 text-rose-400 hover:bg-rose-500/10 font-mono text-xs flex items-center gap-1.5 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove Token
              </button>
            )}
          </div>
        </form>

        <p className="text-xs text-[#526882] font-mono leading-relaxed pt-2 border-t border-[#1a2634]">
          🔒 Your token is linked to your user account and stored using Row Level Security. CodeMap only uses this token to perform GitHub operations on your behalf when you trigger an action.
        </p>
      </div>
    </div>
  );
}
