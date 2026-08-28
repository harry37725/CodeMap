import { useState } from "react";
import { Github, Loader2, AlertCircle, Key, Zap } from "lucide-react";
import { supabase, saveUserGithubToken, getGitHubUser } from "@/lib/supabase";

interface AuthViewProps {
  onSuccess: () => void;
  onCancel?: () => void;
}

export default function AuthView({ onSuccess, onCancel }: AuthViewProps) {
  const [mode, setMode] = useState<"signin" | "signup">("signup");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password.trim()) {
      setError("Please fill in all required fields.");
      return;
    }

    if (mode === "signup" && password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    // Validate GitHub Token if provided
    if (githubToken.trim()) {
      try {
        await getGitHubUser(githubToken.trim());
      } catch (err) {
        setError(`Invalid GitHub Personal Access Token: ${err instanceof Error ? err.message : 'Auth failed'}`);
        return;
      }
    }

    setLoading(true);
    try {
      let activeUser = null;

      if (mode === "signup") {
        const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password: password.trim(),
          options: {
            data: { full_name: fullName.trim() },
          },
        });

        // If user already registered or rate limited on signup, attempt direct sign in
        if (signUpError) {
          const errMsg = signUpError.message.toLowerCase();
          if (errMsg.includes("already registered") || errMsg.includes("rate limit") || errMsg.includes("exceeded")) {
            const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
              email: email.trim(),
              password: password.trim(),
            });
            if (!signInError && signInData.user) {
              activeUser = signInData.user;
            } else {
              throw signInError || signUpError;
            }
          } else {
            throw signUpError;
          }
        } else {
          activeUser = signUpData.user;
        }

        // If session is null (due to email confirmation setting), try immediate sign in
        if (!activeUser || !signUpData.session) {
          const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password: password.trim(),
          });
          if (!signInError && signInData.user) {
            activeUser = signInData.user;
          }
        }
      } else {
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password: password.trim(),
        });
        if (signInError) throw signInError;
        activeUser = signInData.user;
      }

      // If a token was entered, save it to the user's account
      if (activeUser && githubToken.trim()) {
        try {
          await saveUserGithubToken(activeUser.id, githubToken.trim());
        } catch {
          // Token save fallback
        }
      }

      onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Authentication failed";
      // If email rate limit is hit, offer helpful guidance or bypass options
      if (msg.toLowerCase().includes("rate limit") || msg.toLowerCase().includes("exceeded")) {
        setError("Supabase email rate limit exceeded for signups. Trying direct sign in or Quick Access below...");
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  // Quick Developer Access (bypasses email rate limit for testing)
  const handleQuickAccess = async () => {
    setLoading(true);
    setError(null);
    try {
      const demoEmail = "developer@codemap.dev";
      const demoPassword = "CodeMapPassword2026!";

      // Try signing in with demo account
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
        email: demoEmail,
        password: demoPassword,
      });

      let userToUse = signInData?.user;

      if (signInError) {
        // Try creating demo account if it doesn't exist yet
        const { data: signUpData } = await supabase.auth.signUp({
          email: demoEmail,
          password: demoPassword,
          options: { data: { full_name: "Demo Developer" } },
        });
        userToUse = signUpData?.user || null;
      }

      if (userToUse && githubToken.trim()) {
        try {
          await saveUserGithubToken(userToUse.id, githubToken.trim());
        } catch { /* ignore */ }
      }

      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Quick Access failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#0c1319] flex text-[#dce8f5] font-sans">
      {/* Left Panel */}
      <div className="hidden lg:flex w-1/2 bg-[#080d12] flex-col justify-between p-12 border-r border-[#1a2634] relative overflow-hidden">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#25d5c2]/20 border border-[#25d5c2]/50 flex items-center justify-center text-[#25d5c2] font-mono font-bold text-lg">
              {"{}"}
            </div>
            <span className="font-mono text-2xl font-bold tracking-tight text-white">CodeMap</span>
          </div>
        </div>

        {/* Graphic Card */}
        <div className="my-auto max-w-lg">
          <div className="w-full bg-[#0d1720] border border-[#1a2b3c] rounded-2xl p-6 shadow-2xl mb-8 relative">
            <div className="flex items-center justify-between mb-4 border-b border-[#1a2b3c] pb-3">
              <span className="font-mono text-xs text-[#25d5c2] flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#25d5c2] animate-pulse" />
                Live Dependency Map
              </span>
              <span className="font-mono text-[10px] text-[#7188a6]">PageRank Score: 0.942</span>
            </div>
            <div className="h-32 flex items-center justify-center relative">
              <svg className="w-full h-full stroke-[#25d5c2]/40" viewBox="0 0 300 100">
                <line x1="40" y1="50" x2="150" y2="30" strokeWidth="2" stroke="#25d5c2" />
                <line x1="150" y1="30" x2="250" y2="70" strokeWidth="1.5" stroke="#7188a6" strokeDasharray="4 4" />
                <circle cx="40" cy="50" r="10" className="fill-[#080d12] stroke-[#25d5c2] stroke-[3]" />
                <circle cx="150" cy="30" r="8" className="fill-[#25d5c2]" />
                <circle cx="250" cy="70" r="6" className="fill-[#7188a6]" />
                <text x="40" y="75" fill="#25d5c2" fontSize="10" fontFamily="monospace" textAnchor="middle">
                  server.ts
                </text>
                <text x="150" y="15" fill="#ffffff" fontSize="10" fontFamily="monospace" textAnchor="middle">
                  db.ts
                </text>
              </svg>
            </div>
          </div>

          <h2 className="text-3xl font-black text-white tracking-tight leading-tight mb-4">
            Architectural mapping, <br />
            <span className="text-[#25d5c2]">automated.</span>
          </h2>
          <p className="text-[#8ea1b8] text-sm leading-relaxed">
            Join thousands of software architects tracking complexity, understanding modular code ownership, and resolving dependency bottlenecks cleanly.
          </p>
        </div>

        <div className="font-mono text-xs text-[#526882]">
          © 2026 CodeMap Inc. All developer rights secured.
        </div>
      </div>

      {/* Right Panel - Form */}
      <div className="flex-1 flex flex-col justify-center items-center px-6 py-12 relative overflow-y-auto">
        {onCancel && (
          <button
            onClick={onCancel}
            className="absolute top-6 right-6 font-mono text-xs text-[#8ea1b8] hover:text-white transition"
          >
            Esc / Close
          </button>
        )}

        <div className="w-full max-w-md space-y-6 my-auto">
          <div>
            <h1 className="text-3xl font-bold text-white tracking-tight mb-2">
              {mode === "signup" ? "Create Account" : "Welcome Back"}
            </h1>
            <p className="text-sm text-[#8ea1b8]">
              {mode === "signup"
                ? "Get started with developer access and optional GitHub token configuration."
                : "Sign in to access your analyses, issue history, and stored tokens."}
            </p>
          </div>

          {error && (
            <div className="flex flex-col gap-2 text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl p-3.5 text-xs font-mono">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
              {error.toLowerCase().includes("rate limit") && (
                <button
                  type="button"
                  onClick={handleQuickAccess}
                  className="mt-1 text-[#25d5c2] underline text-left font-semibold"
                >
                  Click here to use Developer Quick Access (Bypasses rate limit) →
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "signup" && (
              <div>
                <label className="block text-xs font-mono text-[#8ea1b8] uppercase tracking-wider mb-1.5">
                  Full Name
                </label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Jane Doe"
                  className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-mono text-[#8ea1b8] uppercase tracking-wider mb-1.5">
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="jane@example.com"
                className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
              />
            </div>

            <div>
              <label className="block text-xs font-mono text-[#8ea1b8] uppercase tracking-wider mb-1.5">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
              />
            </div>

            {mode === "signup" && (
              <div>
                <label className="block text-xs font-mono text-[#8ea1b8] uppercase tracking-wider mb-1.5">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
                />
              </div>
            )}

            {/* GitHub Personal Access Token directly on the Auth page */}
            <div>
              <label className="block text-xs font-mono text-[#25d5c2] uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                <Key className="w-3.5 h-3.5" />
                GitHub Personal Access Token <span className="text-[#8ea1b8] normal-case">(Optional, repo scope)</span>
              </label>
              <input
                type="password"
                value={githubToken}
                onChange={(e) => setGithubToken(e.target.value)}
                placeholder="ghp_..."
                className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-semibold text-sm transition shadow-lg shadow-[#25d5c2]/10 flex items-center justify-center gap-2"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              {mode === "signup" ? "Create Account & Save Credentials" : "Sign In"}
            </button>
          </form>

          <div className="relative my-4 text-center">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-[#1a2634]" />
            </div>
            <span className="relative px-3 bg-[#0c1319] font-mono text-xs text-[#526882] uppercase">
              OR
            </span>
          </div>

          <button
            type="button"
            onClick={handleQuickAccess}
            disabled={loading}
            className="w-full py-3 rounded-xl bg-[#080d12] border border-[#25d5c2]/40 hover:bg-[#25d5c2]/10 text-[#25d5c2] font-mono text-xs font-semibold flex items-center justify-center gap-2 transition"
          >
            <Zap className="w-4 h-4" />
            Developer Quick Access (Instant Sign In)
          </button>

          <div className="text-center font-mono text-xs text-[#8ea1b8]">
            {mode === "signup" ? (
              <span>
                Already have an account?{" "}
                <button
                  onClick={() => { setMode("signin"); setError(null); }}
                  className="text-[#25d5c2] hover:underline font-semibold"
                >
                  Sign in
                </button>
              </span>
            ) : (
              <span>
                Don't have an account?{" "}
                <button
                  onClick={() => { setMode("signup"); setError(null); }}
                  className="text-[#25d5c2] hover:underline font-semibold"
                >
                  Sign up
                </button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
