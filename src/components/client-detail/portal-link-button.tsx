import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createPortalLink, emailPortalLink, revokePortalLink } from "@/lib/client-portal.functions";

/** Staff: give the client a private link to see their invoices and filings. */
export function PortalLinkButton({ clientId }: { clientId: string }) {
  const create = useServerFn(createPortalLink);
  const revoke = useServerFn(revokePortalLink);
  const mail = useServerFn(emailPortalLink);
  async function email() {
    if (!confirm("Email a new portal link to this client? Any earlier link stops working.")) return;
    try {
      const r = await mail({ data: { client_id: clientId, origin: window.location.origin } });
      toast.success(`Portal link emailed to ${r.sentTo}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not email the link");
    }
  }
  async function make() {
    if (!confirm("Create a portal link for this client? Any earlier link stops working.")) return;
    try {
      const { token } = await create({ data: { client_id: clientId } });
      const url = `${window.location.origin}/portal/${token}`;
      try {
        await navigator.clipboard.writeText(url);
        toast.success("Portal link copied. Send it to the client (valid 6 months).");
      } catch {
        window.prompt("Copy this portal link and send it to the client:", url);
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Could not create the link");
    }
  }
  async function stop() {
    if (!confirm("Stop the client's portal link from working?")) return;
    try {
      await revoke({ data: { client_id: clientId } });
      toast.success("Portal link revoked");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not revoke the link");
    }
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => void make()} title="Create a private link for the client">
        <Link2 className="h-3.5 w-3.5 mr-1" />
        Portal link
      </Button>
      <button onClick={() => void email()} className="text-xs text-primary hover:underline">
        Email it
      </button>
      <button onClick={() => void stop()} className="text-xs text-muted-foreground hover:text-destructive hover:underline">
        Revoke
      </button>
    </>
  );
}
