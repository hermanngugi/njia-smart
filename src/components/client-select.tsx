import { useEffect, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type Option = { value: string; label: string };
type Hit = { id: string; company_name: string; kra_pin: string | null };

const MIN_CHARS = 3;
const db = supabase as any;

/**
 * Pick a client by searching, not by scrolling a list. Needs 3+ characters, shows at most ten
 * matches, and choosing one opens that client for the person while they work on it.
 */
export function ClientSelect({
  value,
  onChange,
  emptyLabel,
  extra = [],
  required,
  className = "",
  ariaLabel = "Client",
  placeholder = "Search for a client…",
}: {
  value: string;
  onChange: (id: string) => void;
  /** Label for "no client" (e.g. "No client"); leave out when a client is required. */
  emptyLabel?: string;
  /** Fixed extra choices shown above the search (e.g. Internal, Add a new client). */
  extra?: Option[];
  required?: boolean;
  className?: string;
  ariaLabel?: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [label, setLabel] = useState("");
  const box = useRef<HTMLDivElement>(null);

  // Name of the current value (set from a pick, or looked up for an existing record).
  useEffect(() => {
    if (!value) return setLabel("");
    const fixed = extra.find((o) => o.value === value);
    if (fixed) return setLabel(fixed.label);
    let live = true;
    db.from("clients")
      .select("company_name")
      .eq("id", value)
      .maybeSingle()
      .then(({ data }: any) => live && setLabel(data?.company_name ?? "Selected client"));
    return () => {
      live = false;
    };
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    const term = q.trim();
    if (!open || term.length < MIN_CHARS) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let live = true;
    const t = setTimeout(async () => {
      const { data, error } = await db.rpc("search_clients", { _q: term });
      if (!live) return;
      setSearching(false);
      if (error) {
        toast.error(error.message);
        setHits([]);
      } else setHits((data ?? []) as Hit[]);
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, open]);

  async function pick(hit: Hit) {
    const { error } = await db.rpc("open_client", { _client_id: hit.id });
    if (error) return toast.error(error.message);
    setLabel(hit.company_name);
    onChange(hit.id);
    setOpen(false);
    setQ("");
  }
  function choose(v: string, l: string) {
    setLabel(l);
    onChange(v);
    setOpen(false);
    setQ("");
  }

  return (
    <div ref={box} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="w-full h-9 px-3 rounded-md border bg-background text-sm text-left flex items-center justify-between gap-2"
      >
        <span className={`truncate ${value ? "" : "text-muted-foreground"}`}>
          {value ? label : (emptyLabel ?? placeholder)}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
      </button>
      {required && (
        <input
          tabIndex={-1}
          aria-hidden
          required
          value={value}
          onChange={() => {}}
          className="absolute inset-x-0 bottom-0 h-0 w-full opacity-0 pointer-events-none"
        />
      )}
      {open && (
        <div className="absolute z-50 mt-1 w-full min-w-[16rem] rounded-md border bg-popover text-popover-foreground shadow-md">
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="h-4 w-4 opacity-60" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Type a name or KRA PIN…"
              className="h-9 w-full bg-transparent text-sm outline-none"
              aria-label="Search clients"
            />
          </div>
          <ul role="listbox" className="max-h-64 overflow-y-auto py-1 text-sm">
            {emptyLabel && (
              <li>
                <button
                  type="button"
                  onClick={() => choose("", "")}
                  className="w-full px-3 py-1.5 text-left hover:bg-muted"
                >
                  {emptyLabel}
                </button>
              </li>
            )}
            {extra.map((o) => (
              <li key={o.value}>
                <button
                  type="button"
                  onClick={() => choose(o.value, o.label)}
                  className="w-full px-3 py-1.5 text-left hover:bg-muted"
                >
                  {o.label}
                </button>
              </li>
            ))}
            {q.trim().length < MIN_CHARS && (
              <li className="px-3 py-2 text-xs text-muted-foreground">
                Type at least {MIN_CHARS} letters to find a client.
              </li>
            )}
            {searching && <li className="px-3 py-2 text-xs text-muted-foreground">Searching…</li>}
            {!searching && q.trim().length >= MIN_CHARS && hits.length === 0 && (
              <li className="px-3 py-2 text-xs text-muted-foreground">No matching client.</li>
            )}
            {hits.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => void pick(h)}
                  className="w-full px-3 py-1.5 text-left hover:bg-muted flex justify-between gap-3"
                >
                  <span className="truncate">{h.company_name}</span>
                  {h.kra_pin && <span className="text-xs text-muted-foreground">{h.kra_pin}</span>}
                </button>
              </li>
            ))}
            {hits.length === 10 && (
              <li className="px-3 py-1 text-[11px] text-muted-foreground">
                Showing 10. Type more to narrow it down.
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
