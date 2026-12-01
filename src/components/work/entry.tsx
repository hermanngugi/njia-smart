import { formatDate } from "@/lib/format";
import { progressOf, STATUS, type Target, type WorkLog } from "./shared";

export function Entry({
  log,
  who,
  target,
  type,
  children,
}: {
  log: WorkLog;
  who?: string;
  target?: string;
  type?: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="py-3 text-sm space-y-1">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 break-words">
          <span className="font-medium">{log.title}</span>
          {log.quantity > 1 && <span className="text-muted-foreground"> × {log.quantity}</span>}
          <div className="text-xs text-muted-foreground">
            {[who, formatDate(log.work_date), type, target].filter(Boolean).join(" · ")}
          </div>
        </div>
        <span className={`text-[11px] px-1.5 py-0.5 rounded ${STATUS[log.status].tone}`}>
          {STATUS[log.status].label}
        </span>
      </div>
      {log.details && <p className="whitespace-pre-wrap break-words">{log.details}</p>}
      {log.evidence_url && (
        <a
          href={log.evidence_url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline text-xs break-all"
        >
          {log.evidence_url}
        </a>
      )}
      {log.review_note && <p className="text-xs">Director: {log.review_note}</p>}
      {children}
    </li>
  );
}

export function TargetBar({ target, logs }: { target: Target; logs: WorkLog[] }) {
  const { verified, waiting } = progressOf(target.id, logs);
  return (
    <div className="text-sm">
      <div className="flex justify-between gap-2">
        <span className="min-w-0 break-words">{target.title}</span>
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {verified} of {target.target_qty} verified{waiting ? ` · ${waiting} waiting` : ""}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
        <div
          className="h-full bg-primary"
          style={{ width: `${Math.min(100, (verified / target.target_qty) * 100)}%` }}
        />
      </div>
    </div>
  );
}
