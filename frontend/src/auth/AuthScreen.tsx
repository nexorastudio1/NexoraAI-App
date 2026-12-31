import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useAuth } from "./AuthProvider";

type ScreenMode = "signin" | "signup" | "forgot" | "verify" | "recovery";

interface Props {
  mode?: ScreenMode;
  verificationEmail?: string;
  onRecoveryComplete?: () => void;
}

function AuthCard({ children }: { children: ReactNode }) {
  return (
    <main className="auth-page min-h-dvh w-full flex items-center justify-center px-4 py-8 sm:px-6">
      <div className="auth-card w-full max-w-md rounded-3xl border border-white/10 p-6 sm:p-9 shadow-2xl">
        <div className="flex items-center gap-3 mb-8">
          <img src="/logo-mark.png" alt="" className="h-11 w-11 object-contain" />
          <div>
            <p className="font-display font-semibold tracking-[0.12em] text-base-50">NEXORA <span className="text-base-50/45">AI</span></p>
            <p className="text-xs text-base-50/45">Your private AI workspace</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}

export function AuthSetupScreen() {
  return (
    <AuthCard>
      <span className="inline-flex rounded-full bg-amber-400/10 px-3 py-1 text-xs text-amber-200 mb-3">Account setup needed</span>
      <h1 className="font-display text-2xl font-semibold text-base-50">Connect your Supabase project</h1>
      <p className="text-sm text-base-50/55 mt-2 leading-6">
        Secure accounts and private cloud storage are not enabled until a real Supabase project is configured.
      </p>
      <div className="mt-5 rounded-xl bg-black/20 border border-white/10 p-4 font-mono text-xs leading-6 text-base-50/75 overflow-x-auto">
        <div>VITE_SUPABASE_URL=...</div>
        <div>VITE_SUPABASE_PUBLISHABLE_KEY=...</div>
      </div>
      <p className="mt-4 text-xs leading-5 text-base-50/45">
        Add these to <code>frontend/.env</code>, then run the SQL in <code>supabase/schema.sql</code> in your project. Keep Google OAuth and email confirmations enabled in Supabase Auth.
      </p>
    </AuthCard>
  );
}

export function AuthLoadingScreen({ message = "Restoring your secure session…" }: { message?: string }) {
  return (
    <AuthCard>
      <div className="generation-spinner mb-4" />
      <p className="text-sm text-base-50/65">{message}</p>
    </AuthCard>
  );
}

export function AuthErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <AuthCard>
      <h1 className="font-display text-xl font-semibold text-base-50">Could not load your private workspace</h1>
      <p className="text-sm text-base-50/55 mt-2 leading-6">{message}</p>
      <button onClick={onRetry} className="mt-5 w-full rounded-xl bg-ember px-4 py-3 text-sm font-semibold text-onaccent">Try again</button>
    </AuthCard>
  );
}

export function AuthScreen({ mode: requestedMode = "signin", verificationEmail, onRecoveryComplete }: Props) {
  const auth = useAuth();
  const googleSignInEnabled = import.meta.env.VITE_GOOGLE_AUTH_ENABLED === "true";
  const [mode, setMode] = useState<ScreenMode>(requestedMode);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState(verificationEmail || "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [resendSeconds, setResendSeconds] = useState(0);

  useEffect(() => setMode(requestedMode), [requestedMode]);
  useEffect(() => {
    if (verificationEmail) setEmail(verificationEmail);
  }, [verificationEmail]);
  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setTimeout(() => setResendSeconds((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendSeconds]);

  const changeMode = (next: ScreenMode) => {
    setMode(next);
    setError("");
    setNotice("");
    setPassword("");
    setConfirmPassword("");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      if (mode === "signup") {
        if (displayName.trim().length < 2) throw new Error("Enter a display name with at least 2 characters.");
        if (password.length < 8) throw new Error("Use a password with at least 8 characters.");
        if (password !== confirmPassword) throw new Error("The passwords do not match.");
        await auth.signUp(email.trim(), password, displayName);
        setEmail(email.trim());
        changeMode("verify");
        setResendSeconds(60);
        setNotice("We sent a six-digit verification code. Enter it below to activate your account.");
      } else if (mode === "signin") {
        await auth.signIn(email.trim(), password);
      } else if (mode === "forgot") {
        await auth.sendPasswordReset(email.trim());
        setNotice("If an account uses this address, a password reset link will arrive shortly.");
      } else if (mode === "verify") {
        if (!email.trim()) throw new Error("Enter the email address you registered with.");
        if (!/^\d{6}$/.test(verificationCode)) throw new Error("Enter the six-digit code from your email.");
        await auth.verifyEmail(email.trim(), verificationCode);
        setNotice("Email verified. Your account is ready.");
        setVerificationCode("");
        setMode("signin");
      } else {
        if (password.length < 8) throw new Error("Use a password with at least 8 characters.");
        if (password !== confirmPassword) throw new Error("The passwords do not match.");
        await auth.updatePassword(password);
        setPassword("");
        setConfirmPassword("");
        setNotice("Password updated. Your account is ready.");
        onRecoveryComplete?.();
      }
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : "That request could not be completed. Try again.";
      if (mode === "signin" && /not confirmed|not verified/i.test(message)) {
        setMode("verify");
        setError("Verify your email address before signing in. You can request another verification email below.");
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (!email.trim()) throw new Error("Enter the email address you registered with.");
      await auth.resendVerification(email.trim());
      setResendSeconds(60);
      setNotice("A fresh six-digit code has been requested. Check your inbox and spam folder.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "A new code could not be sent.");
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setBusy(true);
    setError("");
    try {
      await auth.signInWithGoogle();
    } catch (oauthError) {
      setError(oauthError instanceof Error ? oauthError.message : "Google sign-in could not be started.");
      setBusy(false);
    }
  };

  const isFormMode = mode === "signin" || mode === "signup" || mode === "forgot" || mode === "recovery";
  const title = mode === "signup" ? "Create your account"
    : mode === "forgot" ? "Reset your password"
      : mode.startsWith("verify") ? "Verify your email"
        : mode === "recovery" ? "Choose a new password" : "Welcome back";

  return (
    <AuthCard>
      <h1 className="font-display text-2xl font-semibold text-base-50">{title}</h1>
      <p className="text-sm text-base-50/55 mt-2 mb-6">
        {mode === "signup" ? "Create a private Nexora workspace for your chats and settings."
          : mode === "forgot" ? "We’ll send a one-time reset link to your email address."
          : mode.startsWith("verify") ? "Enter the six-digit code sent to your email to activate your account."
              : mode === "recovery" ? "Use a new password with at least 8 characters."
                : "Sign in to continue to your private AI workspace."}
      </p>

      {mode === "signin" && googleSignInEnabled && (
        <button type="button" disabled={busy} onClick={handleGoogle} className="w-full flex justify-center items-center gap-3 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-3 text-sm font-medium text-base-50 hover:bg-white/[0.07] disabled:opacity-50 transition-colors">
          <span className="font-bold text-base">G</span> Continue with Google
        </button>
      )}
      {mode === "signin" && googleSignInEnabled && <div className="flex items-center gap-3 my-5 text-[11px] uppercase tracking-wider text-base-50/35"><span className="h-px bg-white/10 flex-1" />or email<span className="h-px bg-white/10 flex-1" /></div>}

      {mode.startsWith("verify") && (
        <div className="rounded-xl border border-white/10 bg-white/[0.035] p-4 text-sm text-base-50/65 mb-5 break-words">
          Verification email for <strong className="text-base-50">{email || "your account"}</strong>
        </div>
      )}

      {error && <p role="alert" className="rounded-lg bg-red-500/10 border border-red-400/20 px-3 py-2 text-xs leading-5 text-red-300 mb-3">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-emerald-400/10 border border-emerald-400/20 px-3 py-2 text-xs leading-5 text-emerald-200 mb-3">{notice}</p>}

      {isFormMode && (
        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === "signup" && <label className="block"><span className="sr-only">Display name</span><input autoComplete="name" required minLength={2} maxLength={80} value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Display name" className="auth-input" /></label>}
          {(mode !== "recovery") && <label className="block"><span className="sr-only">Email address</span><input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email address" className="auth-input" /></label>}
          {mode === "signin" && <label className="block"><span className="sr-only">Password</span><input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password" className="auth-input" /></label>}
          {(mode === "signup" || mode === "recovery") && <>
            <label className="block"><span className="sr-only">New password</span><input type="password" autoComplete={mode === "signup" ? "new-password" : "new-password"} required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password (at least 8 characters)" className="auth-input" /></label>
            <label className="block"><span className="sr-only">Confirm password</span><input type="password" autoComplete="new-password" required minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Confirm password" className="auth-input" /></label>
          </>}
          {mode === "forgot" && <label className="block"><span className="sr-only">Email address</span><input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email address" className="auth-input" /></label>}

          {mode === "signin" && <div className="text-right"><button type="button" onClick={() => changeMode("forgot")} className="text-xs text-base-50/55 hover:text-base-50">Forgot password?</button></div>}
          {mode === "forgot" && <button type="submit" disabled={busy} className="w-full rounded-xl bg-ember px-4 py-3 text-sm font-semibold text-onaccent hover:brightness-110 disabled:opacity-50 transition-all">{busy ? "Please wait…" : "Send reset link"}</button>}
          {(mode === "signin" || mode === "signup" || mode === "recovery") && <button type="submit" disabled={busy} className="w-full rounded-xl bg-ember px-4 py-3 text-sm font-semibold text-onaccent hover:brightness-110 disabled:opacity-50 transition-all">
            {busy ? "Please wait…" : mode === "signup" ? "Create account" : mode === "recovery" ? "Update password" : "Sign in"}
          </button>}
        </form>
      )}

      {mode === "verify" && <form onSubmit={handleSubmit} className="space-y-3">
        <label className="block"><span className="sr-only">Email address</span><input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email address" className="auth-input" /></label>
        <label className="block"><span className="sr-only">Six-digit verification code</span><input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={verificationCode} onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit code" className="auth-input tracking-[0.35em]" /></label>
        <button type="submit" disabled={busy || verificationCode.length !== 6} className="w-full rounded-xl bg-ember px-4 py-3 text-sm font-semibold text-onaccent disabled:opacity-50 transition-all">{busy ? "Verifying…" : "Verify email"}</button>
        <button type="button" disabled={busy || resendSeconds > 0} onClick={() => void handleResendVerification()} className="w-full rounded-xl border border-white/10 px-4 py-3 text-sm text-base-50/70 disabled:opacity-50 transition-all">{busy ? "Please wait…" : resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend code"}</button>
      </form>}

      <div className="mt-6 text-center text-xs text-base-50/50">
        {mode === "signin" && <>New to Nexora? <button onClick={() => changeMode("signup")} className="text-base-50 hover:underline">Create an account</button></>}
        {mode === "signup" && <>Already registered? <button onClick={() => changeMode("signin")} className="text-base-50 hover:underline">Sign in</button></>}
        {mode === "forgot" && <button onClick={() => changeMode("signin")} className="text-base-50 hover:underline">Back to sign in</button>}
        {mode.startsWith("verify") && <button onClick={() => changeMode("signin")} className="text-base-50 hover:underline">Back to sign in</button>}
        {mode === "recovery" && <span>Password reset link opened</span>}
      </div>
    </AuthCard>
  );
}
