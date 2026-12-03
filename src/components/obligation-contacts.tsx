import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Eye, EyeOff, Save, Plus, Trash2, Pencil, Check, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function ObligationContacts({
  clientId,
  taxType,
  label,
}: {
  clientId: string;
  taxType: string;
  label: string;
}) {
  const [login, setLogin] = useState<any>({ login_email: "", login_password: "" });
  const [contacts, setContacts] = useState<any[]>([]);
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newContact, setNewContact] = useState({ name: "", email: "", phone: "" });
  const [open, setOpen] = useState(false);
  const [canUseLogin, setCanUseLogin] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: "", email: "", phone: "" });

  async function load() {
    const [l, c] = await Promise.all([
      supabase.rpc("get_obligation_login", { _client_id: clientId, _tax_type: taxType }),
      supabase
        .from("client_obligation_contacts")
        .select("*")
        .eq("client_id", clientId)
        .eq("tax_type", taxType)
        .order("created_at"),
    ]);
    setCanUseLogin(!l.error);
    setLogin(l.data?.[0] ?? { login_email: "", login_password: "" });
    setContacts(c.data ?? []);
  }
  useEffect(() => {
    if (open) load();
  }, [open, clientId, taxType]);

  async function saveLogin() {
    setBusy(true);
    const { error } = await supabase.rpc("save_obligation_login", {
      _client_id: clientId,
      _tax_type: taxType,
      _email: login.login_email ?? "",
      _password: login.login_password ?? "",
    });
    setBusy(false);
    if (error) toast.error(error.message);
    else toast.success("Portal login saved");
  }

  async function addContact() {
    if (!newContact.name.trim()) {
      toast.error("Contact name required");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("client_obligation_contacts").insert({
      client_id: clientId,
      tax_type: taxType,
      name: newContact.name,
      email: newContact.email || null,
      phone: newContact.phone || null,
    });
    setBusy(false);
    if (error) toast.error(error.message);
    else {
      setNewContact({ name: "", email: "", phone: "" });
      load();
    }
  }

  async function saveEdit() {
    if (!edit.name.trim()) {
      toast.error("Contact name required");
      return;
    }
    setBusy(true);
    const { error } = await supabase
      .from("client_obligation_contacts")
      .update({
        name: edit.name.trim(),
        email: edit.email.trim() || null,
        phone: edit.phone.trim() || null,
      })
      .eq("id", editId!);
    setBusy(false);
    if (error) toast.error(error.message);
    else {
      setEditId(null);
      load();
    }
  }

  async function removeContact(id: string) {
    const { error } = await supabase.from("client_obligation_contacts").delete().eq("id", id);
    if (error) toast.error(error.message);
    else load();
  }

  return (
    <div className="border rounded-lg">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between px-3 py-2 text-sm font-medium"
      >
        <span className="uppercase">{label} — portal access &amp; contacts</span>
        <span className="text-xs text-muted-foreground">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="p-3 pt-0 space-y-4">
          {canUseLogin && (
            <div>
              <div className="text-xs text-muted-foreground mb-1">
                Portal login (e.g. iTax, NSSF, SHA)
              </div>
              <div className="grid sm:grid-cols-2 gap-2">
                <Input
                  placeholder="Login email / username"
                  value={login.login_email ?? ""}
                  onChange={(e) => setLogin({ ...login, login_email: e.target.value })}
                />
                <div className="flex items-center gap-1">
                  <Input
                    type={showPwd ? "text" : "password"}
                    placeholder="Login password"
                    value={login.login_password ?? ""}
                    onChange={(e) => setLogin({ ...login, login_password: e.target.value })}
                    className="font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((s) => !s)}
                    className="text-muted-foreground hover:text-foreground p-1 shrink-0"
                    aria-label={showPwd ? "Hide" : "Show"}
                  >
                    {showPwd ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={saveLogin}
                disabled={busy}
              >
                <Save className="h-3.5 w-3.5 mr-1" />
                Save login
              </Button>
            </div>
          )}

          <div>
            <div className="text-xs text-muted-foreground mb-1">
              Additional contacts for this obligation
            </div>
            {contacts.length === 0 && (
              <p className="text-xs text-muted-foreground mb-2">No contacts added yet.</p>
            )}
            <div className="space-y-1 mb-2">
              {contacts.map((c) =>
                editId === c.id ? (
                  <div key={c.id} className="grid sm:grid-cols-4 gap-2 bg-muted/30 rounded p-2">
                    <Input
                      placeholder="Name"
                      value={edit.name}
                      onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                    />
                    <Input
                      placeholder="Email"
                      value={edit.email}
                      onChange={(e) => setEdit({ ...edit, email: e.target.value })}
                    />
                    <Input
                      placeholder="Phone"
                      value={edit.phone}
                      onChange={(e) => setEdit({ ...edit, phone: e.target.value })}
                    />
                    <div className="flex gap-1">
                      <Button size="sm" onClick={saveEdit} disabled={busy}>
                        <Check className="h-3.5 w-3.5 mr-1" />
                        Save
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditId(null)} aria-label="Cancel">
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div
                    key={c.id}
                    className="flex items-center justify-between text-sm bg-muted/30 rounded px-2 py-1"
                  >
                    <span>
                      {c.name}{" "}
                      <span className="text-xs text-muted-foreground">
                        {c.email} {c.phone && `· ${c.phone}`}
                      </span>
                    </span>
                    <span className="flex items-center">
                      <button
                        type="button"
                        onClick={() => {
                          setEditId(c.id);
                          setEdit({ name: c.name ?? "", email: c.email ?? "", phone: c.phone ?? "" });
                        }}
                        className="text-muted-foreground hover:text-foreground p-1"
                        aria-label="Edit contact"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeContact(c.id)}
                        className="text-muted-foreground hover:text-destructive p-1"
                        aria-label="Remove contact"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </div>
                ),
              )}
            </div>
            <div className="grid sm:grid-cols-4 gap-2">
              <Input
                placeholder="Name"
                value={newContact.name}
                onChange={(e) => setNewContact({ ...newContact, name: e.target.value })}
              />
              <Input
                placeholder="Email"
                value={newContact.email}
                onChange={(e) => setNewContact({ ...newContact, email: e.target.value })}
              />
              <Input
                placeholder="Phone"
                value={newContact.phone}
                onChange={(e) => setNewContact({ ...newContact, phone: e.target.value })}
              />
              <Button size="sm" variant="outline" onClick={addContact} disabled={busy}>
                <Plus className="h-3.5 w-3.5 mr-1" />
                Add
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
