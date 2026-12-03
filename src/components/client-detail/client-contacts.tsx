import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus, Trash2, Check, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Contact = { id: string; name: string; role: string | null; email: string | null; phone: string | null };
type Form = { name: string; role: string; email: string; phone: string };
const EMPTY: Form = { name: "", role: "", email: "", phone: "" };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function clean(f: Form) {
  return {
    name: f.name.trim(),
    role: f.role.trim() || null,
    email: f.email.trim().toLowerCase() || null,
    phone: f.phone.trim() || null,
  };
}

function validate(f: Form) {
  if (!f.name.trim()) return "Contact name is required";
  if (f.email.trim() && !EMAIL_RE.test(f.email.trim())) return "That email doesn't look right";
  return null;
}

function Fields({ value, onChange }: { value: Form; onChange: (f: Form) => void }) {
  return (
    <div className="grid sm:grid-cols-2 gap-2">
      <Input placeholder="Name *" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
      <Input
        placeholder="Role (e.g. Director, Finance)"
        value={value.role}
        onChange={(e) => onChange({ ...value, role: e.target.value })}
      />
      <Input
        placeholder="Email"
        type="email"
        value={value.email}
        onChange={(e) => onChange({ ...value, email: e.target.value })}
      />
      <Input placeholder="Phone" value={value.phone} onChange={(e) => onChange({ ...value, phone: e.target.value })} />
    </div>
  );
}

/** Client's main contact people: add, edit and remove (Clients full access), view for everyone else. */
export function ClientContacts({
  clientId,
  contacts,
  onChanged,
}: {
  clientId: string;
  contacts: Contact[];
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const uid = user?.id;
    if (!uid) return;
    supabase
      .rpc("has_full_module", { _user_id: uid, _module: "clients" })
      .then(({ data }) => setCanEdit(!!data));
  }, [user?.id]);

  const startEdit = (c: Contact) => {
    setAdding(false);
    setEditing(c.id);
    setForm({ name: c.name ?? "", role: c.role ?? "", email: c.email ?? "", phone: c.phone ?? "" });
  };
  const cancel = () => {
    setEditing(null);
    setAdding(false);
    setForm(EMPTY);
  };

  const save = async () => {
    const err = validate(form);
    if (err) return toast.error(err);
    setBusy(true);
    const { error } = editing
      ? await supabase.from("client_contacts").update(clean(form)).eq("id", editing)
      : await supabase.from("client_contacts").insert({ client_id: clientId, ...clean(form) });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(editing ? "Contact updated" : "Contact added");
    cancel();
    onChanged();
  };

  const remove = async (c: Contact) => {
    if (!window.confirm(`Remove ${c.name}?`)) return;
    const { error } = await supabase.from("client_contacts").delete().eq("id", c.id);
    if (error) return toast.error(error.message);
    onChanged();
  };

  return (
    <div className="bg-card border rounded-lg p-4">
      <div className="flex items-center justify-between mb-2">
        <h3 className="font-semibold">Contacts</h3>
        {canEdit && !adding && !editing && (
          <Button size="sm" variant="outline" onClick={() => (setAdding(true), setForm(EMPTY))}>
            <Plus className="h-3.5 w-3.5 mr-1" /> Add contact
          </Button>
        )}
      </div>

      {contacts.length === 0 && !adding && <p className="text-sm text-muted-foreground">No contacts yet.</p>}

      {contacts.map((c) =>
        editing === c.id ? (
          <div key={c.id} className="py-2 border-b last:border-0 space-y-2">
            <Fields value={form} onChange={setForm} />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={cancel} disabled={busy}>
                <X className="h-3.5 w-3.5 mr-1" /> Cancel
              </Button>
              <Button size="sm" onClick={save} disabled={busy}>
                <Check className="h-3.5 w-3.5 mr-1" /> Save
              </Button>
            </div>
          </div>
        ) : (
          <div key={c.id} className="flex items-start gap-2 py-2 border-b last:border-0 text-sm">
            <div className="flex-1 min-w-0">
              <div className="font-medium">
                {c.name} {c.role && <span className="text-xs text-muted-foreground">{c.role}</span>}
              </div>
              <div className="text-xs text-muted-foreground truncate">
                {[c.email, c.phone].filter(Boolean).join(" · ") || "No email or phone"}
              </div>
            </div>
            {canEdit && !adding && !editing && (
              <>
                <button
                  type="button"
                  onClick={() => startEdit(c)}
                  className="p-1 text-muted-foreground hover:text-foreground"
                  aria-label={`Edit ${c.name}`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => remove(c)}
                  className="p-1 text-muted-foreground hover:text-destructive"
                  aria-label={`Remove ${c.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        ),
      )}

      {adding && (
        <div className="pt-2 space-y-2">
          <Fields value={form} onChange={setForm} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={cancel} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={busy}>
              <Check className="h-3.5 w-3.5 mr-1" /> Add
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
