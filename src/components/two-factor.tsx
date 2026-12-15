import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

const mfa = () => supabase.auth.mfa;
const FIELD = "h-9 px-3 rounded-md border bg-background text-sm";

/** Settings card: turn two-factor sign-in (authenticator app) on or off. */
export function TwoFactorCard() {
  const [factors, setFactors] = useState<any[]>([]);
  const [setup, setSetup] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await mfa().listFactors();
    setFactors((data?.totp ?? []).filter((f: any) => f.status === "verified"));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function start() {
    setBusy(true);
    // Clear any half-finished setup first, otherwise enrolling again is refused.
    const { data: all } = await mfa().listFactors();
    for (const f of (all?.all ?? []).filter((x: any) => x.status === "unverified")) await mfa().unenroll({ factorId: f.id });
    const { data, error } = await mfa().enroll({ factorType: "totp", friendlyName: `Phone ${new Date().toISOString().slice(0, 10)}` });
    setBusy(false);
    if (error || !data) return toast.error(error?.message ?? "Could not start setup");
    setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }
  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!setup) return;
    setBusy(true);
    const ch = await mfa().challenge({ factorId: setup.id });
    if (ch.error) { setBusy(false); return toast.error(ch.error.message); }
    const v = await mfa().verify({ factorId: setup.id, challengeId: ch.data.id, code: code.trim() });
    setBusy(false);
    if (v.error) return toast.error("That code is not right. Check the time on your phone and try again.");
    toast.success("Two-factor sign-in is on");
    setSetup(null);
    setCode("");
    void load();
  }
  async function turnOff(id: string) {
    if (!confirm_("Turn off two-factor sign-in? You will need to enter a current code to confirm.")) return;
    const c = window.prompt("Enter the 6-digit code from your authenticator app");
    if (!c) return;
    setBusy(true);
    const ch = await mfa().challenge({ factorId: id });
    const v = ch.error ? ch : await mfa().verify({ factorId: id, challengeId: ch.data.id, code: c.trim() });
    if (v.error) { setBusy(false); return toast.error("Wrong code"); }
    const { error } = await mfa().unenroll({ factorId: id });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Two-factor sign-in is off");
    void load();
  }

  const on = factors.length > 0;
  return (
    <div className="bg-card border rounded-lg p-5 space-y-3">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-primary" />
        <h2 className="font-semibold">Two-factor sign-in</h2>
        <span className={`rounded-full px-2 py-0.5 text-xs ${on ? "bg-emerald-100 text-emerald-800" : "bg-muted"}`}>{on ? "On" : "Off"}</span>
      </div>
      <p className="text-sm text-muted-foreground">
        After your password you also enter a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy). It protects your account if your password is stolen.
      </p>
      {!on && !setup && <button onClick={start} disabled={busy} className="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">Set up</button>}
      {setup && (
        <form onSubmit={confirm} className="space-y-3">
          <p className="text-sm">1. Scan this with your authenticator app.</p>
          <img src={setup.qr} alt="QR code" className="h-40 w-40 rounded border bg-white p-1" />
          <p className="text-xs text-muted-foreground">Cannot scan? Enter this key instead: <code className="break-all">{setup.secret}</code></p>
          <p className="text-sm">2. Type the 6-digit code it shows.</p>
          <div className="flex gap-2">
            <input className={FIELD} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" />
            <button disabled={busy || code.length !== 6} className="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50">Turn on</button>
            <button type="button" onClick={() => { void mfa().unenroll({ factorId: setup.id }); setSetup(null); }} className="h-9 rounded-md border px-3 text-sm">Cancel</button>
          </div>
        </form>
      )}
      {on && factors.map((f) => (
        <div key={f.id} className="flex items-center justify-between text-sm">
          <span>{f.friendly_name || "Authenticator app"}</span>
          <button onClick={() => void turnOff(f.id)} disabled={busy} className="text-destructive hover:underline">Turn off</button>
        </div>
      ))}
    </div>
  );
}
const confirm_ = (m: string) => window.confirm(m);

/**
 * Wraps the signed-in app. If this person has two-factor on but has only entered their
 * password so far, ask for the code before showing anything.
 */
export function MfaGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<"checking" | "ok" | "ask">("checking");
  const [factorId, setFactorId] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await mfa().getAuthenticatorAssuranceLevel();
        if (data && data.nextLevel === "aal2" && data.currentLevel !== "aal2") {
          const { data: f } = await mfa().listFactors();
          const t = (f?.totp ?? []).find((x: any) => x.status === "verified");
          if (t) { setFactorId(t.id); return setState("ask"); }
        }
      } catch { /* offline: do not lock people out of cached work */ }
      setState("ok");
    })();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const ch = await mfa().challenge({ factorId });
    const v = ch.error ? ch : await mfa().verify({ factorId, challengeId: ch.data.id, code: code.trim() });
    setBusy(false);
    if (v.error) { setCode(""); return toast.error("That code is not right or has expired. Try the next one."); }
    setState("ok");
  }

  if (state === "checking") return <div className="min-h-screen flex items-center justify-center text-sm text-muted-foreground">Loading…</div>;
  if (state === "ask")
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-lg border bg-card p-6">
          <h1 className="text-lg font-semibold">Enter your code</h1>
          <p className="text-sm text-muted-foreground">Open your authenticator app and type the 6-digit code for G.K. Nahashon.</p>
          <input autoFocus className={FIELD + " w-full text-center tracking-widest"} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <button disabled={busy || code.length !== 6} className="h-10 w-full rounded-md bg-primary text-sm text-primary-foreground disabled:opacity-50">Verify</button>
          <button type="button" onClick={() => void supabase.auth.signOut().then(() => (window.location.href = "/login"))} className="w-full text-xs text-muted-foreground hover:underline">Sign out</button>
          <p className="text-xs text-muted-foreground">Lost your phone? Ask the Director or an Admin to reset your two-factor sign-in.</p>
        </form>
      </div>
    );
  return <>{children}</>;
}
