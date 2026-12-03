import { useCallback, useEffect, useRef, useState } from "react";
import { AlarmClock, BellRing, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { playAlarmSound } from "@/lib/sound";
import { formatDateTime } from "@/lib/format";
import { ModalForm } from "./modal-form";

const db = supabase as any;
type Repeat = "none" | "daily" | "weekly" | "monthly";
type Reminder = {
  id: string;
  title: string;
  note: string | null;
  remind_at: string;
  repeat: Repeat;
  snoozed_until: string | null;
};
const REPEATS: Record<Repeat, string> = {
  none: "Once",
  daily: "Every day",
  weekly: "Every week",
  monthly: "Every month",
};
const INPUT = "h-10 px-3 rounded-md border bg-background text-sm w-full";

/** When it next rings: the snooze time if snoozed, otherwise the set time. */
const ringsAt = (r: Reminder) => new Date(r.snoozed_until ?? r.remind_at).getTime();

/** The first repeat of this reminder that is still in the future. */
function nextTime(from: string, repeat: Repeat) {
  const d = new Date(from);
  const now = Date.now();
  do {
    if (repeat === "daily") d.setDate(d.getDate() + 1);
    else if (repeat === "weekly") d.setDate(d.getDate() + 7);
    else d.setMonth(d.getMonth() + 1);
  } while (d.getTime() <= now);
  return d.toISOString();
}

/* Calendar events of type "Reminder" with a time also ring. One-off ones missed in the
   last week still ring when you next log in; repeating ones ring on the day. Whether
   one was snoozed or marked done is saved to your account (reminder_acks), so it
   follows you across devices. */
const CAL = "cal:";
const TASK = "task:";
/** Task deadlines ring at this hour on the day they are due. */
const TASK_HOUR = "09:00";
/** How far back a missed one-off calendar reminder still rings. */
const CATCH_UP_DAYS = 7;
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => ymd(new Date());
const daysAgo = (n: number) => ymd(new Date(Date.now() - n * 86400000));
/** Does this calendar event fall on the given YYYY-MM-DD? */
function occursOn(e: any, day: string) {
  if (e.event_date === day) return true;
  if (e.recurrence === "monthly") return e.event_date.slice(8, 10) === day.slice(8, 10);
  if (e.recurrence === "annual") return e.event_date.slice(5, 10) === day.slice(5, 10);
  return false;
}

/** A date-time box value (local time) for a moment from now. */
function localInput(plusMinutes = 0) {
  const d = new Date(Date.now() + plusMinutes * 60000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

/**
 * Personal alarm-style reminders. A header button opens the list; when one is
 * due, a pop-up rings until it is snoozed or marked done. Reminders only ring
 * while the system is open, and show up as soon as it is opened again.
 */
export function Reminders() {
  const { user } = useAuth();
  const uid = user?.id;
  const [items, setItems] = useState<Reminder[]>([]);
  const [open, setOpen] = useState(false);
  const [cal, setCal] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [filings, setFilings] = useState<any[]>([]);
  const [acks, setAcks] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ title: "", note: "", at: "", repeat: "none" as Repeat });

  const load = useCallback(async () => {
    if (!uid) return;
    const { data, error } = await db
      .from("reminders")
      .select("id, title, note, remind_at, repeat, snoozed_until")
      .eq("done", false)
      .order("remind_at");
    if (!error) setItems(data ?? []);
  }, [uid]);
  const loadAcks = useCallback(async () => {
    if (!uid) return;
    const { data, error } = await db
      .from("reminder_acks")
      .select("key, state")
      .gte("updated_at", new Date(Date.now() - 40 * 86400000).toISOString());
    if (!error) setAcks(Object.fromEntries((data ?? []).map((r: any) => [r.key, r.state])));
  }, [uid]);
  const loadCal = useCallback(async () => {
    if (!uid) return;
    const { data, error } = await db
      .from("calendar_events")
      .select("id, title, notes, event_date, event_time, recurrence, created_by, assigned_to")
      .eq("type", "reminder")
      .not("event_time", "is", null);
    if (!error) setCal(data ?? []);
  }, [uid]);
  const loadTasks = useCallback(async () => {
    if (!uid) return;
    const [t, f] = await Promise.all([
      db
        .from("tasks")
        .select("id, title, due_date")
        .eq("assigned_to", uid)
        .lte("due_date", today())
        .not("status", "in", "(done,cancelled)")
        .limit(500),
      db
        .from("tax_returns")
        .select("id, return_type, due_date")
        .eq("assigned_to", uid)
        .lte("due_date", today())
        .neq("status", "filed")
        .limit(500),
    ]);
    if (!t.error) setTasks(t.data ?? []);
    if (!f.error) setFilings(f.data ?? []);
  }, [uid]);
  useEffect(() => {
    void load();
    void loadCal();
    void loadTasks();
    void loadAcks();
  }, [load, loadCal, loadTasks, loadAcks]);
  useLiveRefresh(["reminder_acks"], loadAcks, {
    enabled: !!user,
    filter: `user_id=eq.${user?.id}`,
  });
  useLiveRefresh(["tasks"], loadTasks, { enabled: !!user });
  useLiveRefresh(["tax_returns"], loadTasks, { enabled: !!user });
  useLiveRefresh(["calendar_events"], loadCal, { enabled: !!user });
  useLiveRefresh(["reminders"], load, { enabled: !!user, filter: `user_id=eq.${user?.id}` });

  // Check the clock every few seconds, and straight away when the tab comes back.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 5000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  const day = today();
  const calState_ = acks;
  const oldest = daysAgo(CATCH_UP_DAYS);
  const calItems: Reminder[] = cal
    .filter((e) => e.created_by === uid || e.assigned_to === uid)
    .map((e): Reminder | null => {
      // One-off events ring on their own date, even if that was a few days ago and you were away.
      // Repeating ones ring on today's occurrence.
      const isOneOff = !e.recurrence || e.recurrence === "none";
      const on = isOneOff ? e.event_date : occursOn(e, day) ? day : null;
      if (!on || on > day || on < oldest) return null;
      const key = `${CAL}${e.id}:${on}`;
      return {
        id: key,
        title: e.title,
        note: e.notes,
        remind_at: new Date(`${on}T${String(e.event_time).slice(0, 5)}:00`).toISOString(),
        repeat: "none" as Repeat,
        snoozed_until: calState_[key] ?? null,
      };
    })
    .filter((r): r is Reminder => !!r && r.snoozed_until !== "done");
  const dueTasks = tasks.filter((t) => t.due_date === day);
  const dueFilings = filings.filter((f) => f.due_date === day);
  const overdueCount =
    tasks.filter((t) => t.due_date < day).length + filings.filter((f) => f.due_date < day).length;
  const mk = (key: string, title: string, note: string | null): Reminder => ({
    id: key,
    title,
    note,
    remind_at: new Date(`${day}T${TASK_HOUR}:00`).toISOString(),
    repeat: "none",
    snoozed_until: calState_[key] ?? null,
  });
  const taskItems: Reminder[] = [
    ...dueTasks.map((t) => mk(`${TASK}${t.id}:${day}`, `Task due today: ${t.title}`, null)),
    ...dueFilings.map((f) =>
      mk(
        `${TASK}filing-${f.id}:${day}`,
        `${String(f.return_type).toUpperCase()} filing due today`,
        null,
      ),
    ),
    ...(overdueCount > 0
      ? [
          mk(
            `${TASK}overdue:${day}`,
            `${overdueCount} overdue ${overdueCount === 1 ? "item" : "items"}`,
            "Tasks and filings assigned to you are past their due date. Open My Work to clear them.",
          ),
        ]
      : []),
  ].filter((r) => r.snoozed_until !== "done");
  const all = [...items, ...calItems, ...taskItems];
  const due = all.filter((r) => ringsAt(r) <= now).sort((a, b) => ringsAt(a) - ringsAt(b));
  const ringing = due[0];
  const upcoming = all.filter((r) => ringsAt(r) > now);

  // Ring every few seconds while a reminder is waiting.
  const ringId = ringing?.id;
  useEffect(() => {
    if (!ringId) return;
    playAlarmSound();
    const t = setInterval(playAlarmSound, 4000);
    return () => clearInterval(t);
  }, [ringId]);

  async function update(id: string, patch: Record<string, unknown>) {
    if (id.startsWith(CAL) || id.startsWith(TASK)) {
      const state = patch.done ? "done" : String(patch.snoozed_until ?? "");
      setAcks((a) => ({ ...a, [id]: state }));
      setNow(Date.now());
      const { error } = await db
        .from("reminder_acks")
        .upsert({ user_id: uid, key: id, state, updated_at: new Date().toISOString() });
      if (error) toast.error("Couldn't save that — it may ring again.");
      return;
    }
    setBusy(true);
    const { error } = await db.from("reminders").update(patch).eq("id", id);
    if (error) toast.error(error.message);
    await load();
    setNow(Date.now());
    setBusy(false);
  }
  const snooze = (r: Reminder, minutes: number) =>
    update(r.id, { snoozed_until: new Date(Date.now() + minutes * 60000).toISOString() });
  const finish = (r: Reminder) =>
    r.repeat === "none"
      ? update(r.id, { done: true, snoozed_until: null })
      : update(r.id, { remind_at: nextTime(r.remind_at, r.repeat), snoozed_until: null });

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !user) return;
    if (!form.title.trim() || !form.at) return toast.error("Give a title and a time.");
    setBusy(true);
    const { error } = await db.from("reminders").insert({
      user_id: user.id,
      title: form.title.trim(),
      note: form.note.trim() || null,
      remind_at: new Date(form.at).toISOString(),
      repeat: form.repeat,
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Reminder set");
    setForm({ title: "", note: "", at: "", repeat: "none" });
    void load();
  }
  async function remove(id: string) {
    const { error } = await db.from("reminders").delete().eq("id", id);
    if (error) toast.error(error.message);
    void load();
  }

  if (!user) return null;
  return (
    <>
      <button
        onClick={() => {
          setForm((f) => ({ ...f, at: f.at || localInput(60) }));
          setOpen(true);
        }}
        title="Reminders"
        aria-label="Reminders"
        className="relative p-2 rounded-md hover:bg-muted text-muted-foreground"
      >
        <AlarmClock className="h-4 w-4" />
        {all.length > 0 && (
          <span className="absolute top-0.5 right-0.5 min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-[10px] leading-4 text-center">
            {all.length}
          </span>
        )}
      </button>

      {open && (
        <ModalForm title="My reminders" onClose={() => setOpen(false)} onSubmit={add}>
          <input
            className={INPUT}
            placeholder="Remind me to…"
            maxLength={200}
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="datetime-local"
              aria-label="When"
              className={INPUT}
              value={form.at}
              onChange={(e) => setForm({ ...form, at: e.target.value })}
            />
            <select
              aria-label="Repeat"
              className={INPUT}
              value={form.repeat}
              onChange={(e) => setForm({ ...form, repeat: e.target.value as Repeat })}
            >
              {Object.entries(REPEATS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <input
            className={INPUT}
            placeholder="Note (optional)"
            maxLength={1000}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
          />
          <button
            className="h-10 w-full rounded-md bg-primary text-primary-foreground text-sm"
            disabled={busy}
          >
            Set reminder
          </button>
          {items.length > 0 && (
            <ul className="divide-y border-t pt-1">
              {items.map((r) => (
                <li key={r.id} className="py-2 flex items-start justify-between gap-2 text-sm">
                  <div className="min-w-0 break-words">
                    <div className="font-medium">{r.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {formatDateTime(r.snoozed_until ?? r.remind_at)}
                      {r.repeat !== "none" && ` · ${REPEATS[r.repeat].toLowerCase()}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    title="Delete"
                    className="p-1 hover:text-destructive"
                    onClick={() => remove(r.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {items.length > 0 && upcoming.length === 0 && (
            <p className="text-xs text-muted-foreground">Nothing else is coming up.</p>
          )}
          <p className="text-xs text-muted-foreground">
            Reminders, calendar events of type Reminder with a time, tasks and filings due today,
            and overdue work (from 9:00) ring while the system is open. Anything missed while you
            were away rings when you log in, and stays up until you snooze it or press Done. Only
            you can see them.
          </p>
        </ModalForm>
      )}

      {ringing && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
          <div
            role="alertdialog"
            aria-label="Reminder"
            className="bg-card w-full max-w-sm rounded-lg p-6 space-y-4 text-center shadow-xl"
          >
            <BellRing className="h-10 w-10 mx-auto text-primary animate-pulse" />
            <div>
              <h2 className="text-xl font-semibold break-words">{ringing.title}</h2>
              {ringing.note && (
                <p className="text-sm text-muted-foreground mt-1 break-words">{ringing.note}</p>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                Set for {formatDateTime(ringing.remind_at)}
                {due.length > 1 && ` · ${due.length - 1} more waiting`}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[5, 10, 30].map((m) => (
                <button
                  key={m}
                  disabled={busy}
                  onClick={() => snooze(ringing, m)}
                  className="h-10 rounded-md border text-sm hover:bg-muted"
                >
                  {m} min
                </button>
              ))}
            </div>
            <button
              disabled={busy}
              onClick={() => finish(ringing)}
              className="h-10 w-full rounded-md bg-primary text-primary-foreground text-sm"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
}
