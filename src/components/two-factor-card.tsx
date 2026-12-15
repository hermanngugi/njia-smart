import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

/** Authenticator-app (TOTP) two-factor sign-in for the signed-in user. */
export function TwoFactorCard() {
  const [factorId, setFactorId] = useState<string | null>(null); // verified factor
  const [setup, setSetup] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase.auth.mfa.listFactors();
    setFactorId(data?.totp?.[0]?.id ?? null);
    setReady(true);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function start() {
    setBusy(true);
    // Drop any half-finished setup first, otherwise a new enrolment is refused.
    const { data: f } = await supabase.auth.mfa.listFactors();
    for (const x of (f?.all ?? []).filter((x) => x.status === "unverified"))
      await supabase.auth.mfa.unenroll({ factorId: x.id });
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` });
    setBusy(false);
    if (error || !data) return toast.error(error?.message ?? "Could not start setup");
    setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    setCode("");
  }
  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!setup) return;
    setBusy(true);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: setup.id, code: code.trim() });
    setBusy(false);
    if (error) return toast.error(error.message || "That code did not work");
    toast.success("Two-factor sign-in is on");
    setSetup(null);
    void load();
  }
  async function cancel() {
    if (setup) await supabase.auth.mfa.unenroll({ factorId: setup.id });
    setSetup(null);
  }
  async function turnOff() {
    if (!factorId || !window.confirm("Turn off two-factor sign-in for your account?")) return;
    setBusy(true);
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Two-factor sign-in is off");
    void load();
  }

  return (
    <div className="bg-card border rounded-lg p-5 space-y-3">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-4 w-4" />
        <h2 className="font-semibold">Two-factor sign-in</h2>
        {ready && factorId && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800">On</span>}
      </div>
      {!ready ? null : setup ? (
        <form onSubmit={confirm} className="space-y-3">
          <p className="text-sm text-muted-foreground">
            1. Open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy) and scan this code.
          </p>
          <img src={setup.qr} alt="Authenticator QR code" className="h-40 w-40 rounded border bg-white p-1" />
          <p className="text-xs text-muted-foreground">
            Cannot scan? Enter this key instead: <span className="font-mono break-all">{setup.secret}</span>
          </p>
          <p className="text-sm text-muted-foreground">2. Type the 6-digit code the app shows.</p>
          <div className="flex gap-2">
            <input
              inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="h-9 w-32 rounded-md border bg-background px-3 text-center tracking-widest"
            />
            <button disabled={busy || code.length !== 6} className="h-9 rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50">Turn on</button>
            <button type="button" onClick={() => void cancel()} className="h-9 rounded-md border px-3 text-sm">Cancel</button>
          </div>
        </form>
      ) : factorId ? (
        <>
          <p className="text-sm text-muted-foreground">You are asked for a code from your authenticator app each time you sign in.</p>
          <button disabled={busy} onClick={() => void turnOff()} className="h-9 rounded-md border px-3 text-sm text-destructive disabled:opacity-50">Turn off</button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">Add a second step at sign-in so a stolen password alone cannot open your account. Recommended for directors, admins and anyone in accounts.</p>
          <button disabled={busy} onClick={() => void start()} className="h-9 rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50">Set up</button>
        </>
      )}
    </div>
  );
}
