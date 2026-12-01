import { useCallback, useEffect, useState } from "react";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { db, FIELD } from "./shared";

export type WorkType = {
  id: string;
  area: string;
  name: string;
  match_key: string | null;
  target_days: number | null;
  active: boolean;
};

export const AREAS: Record<string, string> = {
  tax: "Tax",
  audit: "Audit",
  advisory: "Advisory",
  ict: "ICT",
  accounting: "Accounting",
  marketing: "Marketing",
  admin: "Administration",
  general: "General",
};

/** The work type catalogue. Empty if it cannot be read, so forms keep working. */
export function useWorkTypes() {
  const [types, setTypes] = useState<WorkType[]>([]);
  const reload = useCallback(async () => {
    const { data, error } = await db.from("work_types").select("*").order("name");
    if (!error) setTypes(data ?? []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  useLiveRefresh(["work_types"], reload);
  return { types, reload };
}

export function WorkTypeSelect({
  types,
  value,
  onChange,
  className = FIELD,
}: {
  types: WorkType[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const shown = types.filter((t) => t.active || t.id === value);
  return (
    <select
      className={className}
      value={value}
      aria-label="Type of work"
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Choose a type of work</option>
      {Object.entries(AREAS).map(([area, label]) => {
        const group = shown.filter((t) => t.area === area);
        return group.length ? (
          <optgroup key={area} label={label}>
            {group.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </select>
  );
}
