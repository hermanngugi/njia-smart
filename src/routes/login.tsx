import { optionalSearch } from "@/lib/utils";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";
import { Eye, EyeOff } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

/** Password box with a show/hide eye. */
function PasswordInput({
  value,
  onChange,
  autoComplete,
}: {
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative mt-1">
      <input
        required
        type={show ? "text" : "password"}
        minLength={6}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-10 pl-3 pr-10 rounded-md border bg-background text-sm"
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Hide password" : "Show password"}
        title={show ? "Hide password" : "Show password"}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export const Route = createFileRoute("/login")({
  validateSearch: (s: Record<string, unknown>) =>
    optionalSearch({
      next:
        typeof s.next === "string" && s.next.startsWith("/") && !s.next.startsWith("//")
          ? s.next
          : undefined,
    }),
  component: LoginPage,
});

type ResetStep = "email" | "code" | "password";

function LoginPage() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const { next } = Route.useSearch();
  const goNext = () => {
    if (next) window.location.href = next;
    else navigate({ to: "/dashboard" });
  };
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  // Two-factor step: set when the account has an authenticator app and this session is not verified yet.
  const [mfaFactor, setMfaFactor] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");

  async function needsMfa(): Promise<boolean> {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.nextLevel !== "aal2" || aal.currentLevel === "aal2") return false;
    const { data: f } = await supabase.auth.mfa.listFactors();
    const totp = f?.totp?.[0];
    if (!totp) return false;
    setMfaFactor(totp.id);
    return true;
  }
  async function verifyMfa(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaFactor) return;
    setBusy(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: mfaFactor, code: mfaCode.trim() });
      if (error) throw error;
      toast.success("Welcome back");
      goNext();
    } catch (err: any) {
      toast.error(err.message ?? "That code did not work");
      setMfaCode("");
    } finally {
      setBusy(false);
    }
  }

  // Reset flow state
  const [resetOpen, setResetOpen] = useState(false);
  const [resetStep, setResetStep] = useState<ResetStep>("email");
  const [resetEmail, setResetEmail] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resetBusy, setResetBusy] = useState(false);

  useEffect(() => {
    if (loading || !user) return;
    void needsMfa().then((pending) => {
      if (!pending) goNext();
    });
  }, [user, loading]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (await needsMfa()) return;
      toast.success("Welcome back");
      goNext();
    } catch (err: any) {
      toast.error(err.message ?? "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  function openReset() {
    setResetStep("email");
    setResetEmail(email);
    setResetCode("");
    setNewPassword("");
    setConfirmPassword("");
    setResetOpen(true);
  }

  async function sendResetCode(e: React.FormEvent) {
    e.preventDefault();
    if (!resetEmail) return;
    setResetBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(resetEmail);
      if (error) throw error;
      toast.success("Reset code sent. Check your email (valid for ~15 minutes).");
      setResetStep("code");
    } catch (err: any) {
      toast.error(err.message ?? "Could not send reset code");
    } finally {
      setResetBusy(false);
    }
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    if (!resetCode) return;
    setResetBusy(true);
    try {
      const { error } = await supabase.auth.verifyOtp({
        email: resetEmail,
        token: resetCode.trim(),
        type: "recovery",
      });
      if (error) throw error;
      toast.success("Code verified. Set your new password.");
      setResetStep("password");
    } catch (err: any) {
      toast.error(err.message ?? "Invalid or expired code");
    } finally {
      setResetBusy(false);
    }
  }

  async function updatePassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < 6) {
      toast.error("Password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }
    setResetBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      await supabase.auth.signOut();
      toast.success("Password reset successful. Please sign in.");
      setResetOpen(false);
      setEmail(resetEmail);
      setPassword("");
    } catch (err: any) {
      toast.error(err.message ?? "Could not update password");
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex bg-background">
      <div className="hidden lg:flex flex-col justify-between w-1/2 bg-sidebar text-sidebar-foreground p-12">
        <div className="flex items-center gap-3">
          <div className="h-12 w-12 rounded-lg bg-white flex items-center justify-center overflow-hidden">
            <img
              src="/logo.png"
              alt="G.K Nahashon & Company logo"
              className="h-full w-full object-contain"
            />
          </div>
          <div>
            <div className="font-bold">G.K Nahashon</div>
            <div className="text-xs text-sidebar-foreground/60">& Company</div>
          </div>
        </div>
        <div>
          <h2 className="text-3xl font-bold leading-tight">Reliable. Credible. Consultants</h2>
          <p className="mt-4 text-sidebar-foreground/70">
            Centralize clients, deadlines, audits, tax filings, documents and team communication —
            built for Kenyan firms.
          </p>
        </div>
        <div className="text-xs text-sidebar-foreground/50">© G.K Nahashon & Company</div>
      </div>

      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="lg:hidden mb-8 text-center">
            <img
              src="/logo.png"
              alt="G.K Nahashon & Company logo"
              className="h-20 w-20 mx-auto mb-3 object-contain"
            />
            <div className="font-bold text-lg">G.K Nahashon & Company</div>
            <div className="text-xs text-muted-foreground">Office Management Platform</div>
          </div>
          <h1 className="text-2xl font-bold">Sign in</h1>
          <p className="text-sm text-muted-foreground mt-1">Access your firm's workspace.</p>

          {mfaFactor ? (
            <form onSubmit={verifyMfa} className="mt-6 space-y-4">
              <p className="text-sm text-muted-foreground">
                Enter the 6-digit code from your authenticator app.
              </p>
              <input
                autoFocus
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ""))}
                className="w-full h-10 px-3 rounded-md border bg-background text-center text-lg tracking-widest"
              />
              <button
                disabled={busy || mfaCode.length !== 6}
                type="submit"
                className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-60"
              >
                {busy ? "Checking…" : "Verify"}
              </button>
              <button
                type="button"
                onClick={async () => {
                  await supabase.auth.signOut();
                  setMfaFactor(null);
                  setMfaCode("");
                }}
                className="w-full text-xs text-muted-foreground hover:underline"
              >
                Use a different account
              </button>
            </form>
          ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div>
              <label className="text-sm font-medium">Email</label>
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full h-10 px-3 rounded-md border bg-background text-sm"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Password</label>
              <PasswordInput
                value={password}
                onChange={setPassword}
                autoComplete="current-password"
              />
              <div className="mt-2 text-right">
                <button
                  type="button"
                  onClick={openReset}
                  className="text-xs text-primary hover:underline"
                >
                  Forgot password?
                </button>
              </div>
            </div>
            <button
              disabled={busy}
              type="submit"
              className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-60"
            >
              {busy ? "Please wait…" : "Sign in"}
            </button>
          </form>
          )}
        </div>
      </div>

      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {resetStep === "email" && "Reset your password"}
              {resetStep === "code" && "Enter verification code"}
              {resetStep === "password" && "Set a new password"}
            </DialogTitle>
            <DialogDescription>
              {resetStep === "email" &&
                "Enter your registered office email. We'll send a one-time code (valid ~15 minutes)."}
              {resetStep === "code" && `Enter the code sent to ${resetEmail}.`}
              {resetStep === "password" && "Choose a new password for your account."}
            </DialogDescription>
          </DialogHeader>

          {resetStep === "email" && (
            <form onSubmit={sendResetCode} className="space-y-4">
              <div>
                <label className="text-sm font-medium">Office email</label>
                <input
                  required
                  type="email"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  className="mt-1 w-full h-10 px-3 rounded-md border bg-background text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy}
                className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-60"
              >
                {resetBusy ? "Sending…" : "Send reset code"}
              </button>
            </form>
          )}

          {resetStep === "code" && (
            <form onSubmit={verifyCode} className="space-y-4">
              <div>
                <label className="text-sm font-medium">Verification code</label>
                <input
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value)}
                  placeholder="6-digit code"
                  className="mt-1 w-full h-10 px-3 rounded-md border bg-background text-sm tracking-widest"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy}
                className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-60"
              >
                {resetBusy ? "Verifying…" : "Verify code"}
              </button>
              <button
                type="button"
                onClick={() => setResetStep("email")}
                className="w-full text-xs text-muted-foreground hover:underline"
              >
                Use a different email or resend code
              </button>
            </form>
          )}

          {resetStep === "password" && (
            <form onSubmit={updatePassword} className="space-y-4">
              <div>
                <label className="text-sm font-medium">New password</label>
                <PasswordInput
                  value={newPassword}
                  onChange={setNewPassword}
                  autoComplete="new-password"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Confirm new password</label>
                <PasswordInput
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  autoComplete="new-password"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy}
                className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-60"
              >
                {resetBusy ? "Updating…" : "Update password"}
              </button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
