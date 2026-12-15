import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { getSigningLetter, signEngagementLetter } from "@/lib/engagement-letters.functions";

export const Route = createFileRoute("/sign/$token")({
  head: () => ({ meta: [{ title: "Sign engagement letter – G.K. Nahashon & Company" }, { name: "robots", content: "noindex" }] }),
  loader: ({ params }) => getSigningLetter({ data: { token: params.token } }),
  component: SignPage,
});

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-muted/30 px-4 py-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="text-sm font-semibold">G.K. Nahashon &amp; Company · Certified Public Accountants of Kenya</div>
        {children}
      </div>
    </div>
  );
}
const Msg = ({ t, d }: { t: string; d: string }) => (
  <div className="rounded-lg border bg-card p-6"><h1 className="text-lg font-semibold">{t}</h1><p className="mt-2 text-sm text-muted-foreground">{d}</p></div>
);

function SignPage() {
  const { token } = Route.useParams();
  const letter = Route.useLoaderData() as any;
  const sign = useServerFn(signEngagementLetter);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pdf, setPdf] = useState<string | null>(null);

  if (letter.state === "invalid") return <Shell><Msg t="This link is not valid" d="It may have been cancelled or replaced. Please contact the firm for a new link." /></Shell>;
  if (letter.state === "expired") return <Shell><Msg t="This link has expired" d="Please contact the firm and ask for a new signing link." /></Shell>;
  if (letter.state === "signed") return <Shell><Msg t="Already signed" d={`This letter for ${letter.clientName} was signed on ${new Date(letter.signedAt).toLocaleString("en-GB", { timeZone: "Africa/Nairobi" })}. A copy was sent to the person who signed.`} /></Shell>;
  if (pdf) {
    return (
      <Shell>
        <Msg t="Thank you, the letter is signed" d="The firm has been notified. Download your signed copy below." />
        <a className="inline-block rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground" href={`data:application/pdf;base64,${pdf}`} download="Signed engagement letter.pdf">Download signed copy</a>
      </Shell>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (!agree) return setErr("Please tick the box to confirm.");
    setBusy(true);
    try {
      const r: any = await sign({ data: { token, name, email, agree: true } });
      if (r?.ok) setPdf(r.pdfBase64);
      else setErr(r?.error ?? "Could not sign. Please try again.");
    } catch (x: any) {
      setErr(x?.message ?? "Could not sign. Please try again.");
    }
    setBusy(false);
  }

  return (
    <Shell>
      <div className="rounded-lg border bg-card p-6">
        <h1 className="text-lg font-semibold">{letter.title}</h1>
        <pre className="mt-4 max-h-[60vh] overflow-auto whitespace-pre-wrap font-sans text-sm leading-relaxed">{letter.body}</pre>
      </div>
      <form onSubmit={submit} className="space-y-3 rounded-lg border bg-card p-6">
        <label className="block text-sm">Your full name (this is your signature)
          <input className="mt-1 h-10 w-full rounded-md border bg-background px-3" value={name} onChange={(e) => setName(e.target.value)} required minLength={3} />
        </label>
        <label className="block text-sm">Email for your signed copy (optional)
          <input type="email" className="mt-1 h-10 w-full rounded-md border bg-background px-3" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>I have read this letter and I am authorised to sign it on behalf of {letter.clientName}. I agree that typing my name is my electronic signature.</span>
        </label>
        {err && <p className="text-sm text-destructive">{err}</p>}
        <button disabled={busy} className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-60">{busy ? "Signing…" : "Sign letter"}</button>
      </form>
    </Shell>
  );
}
