/** Calendar quarters, named by their first day (YYYY-MM-01). */
export function recentQuarters(today: string, count = 5): string[] {
  const [y, m] = today.split("-").map(Number);
  const first = y * 4 + Math.floor((m - 1) / 3);
  return Array.from({ length: count }, (_, i) => {
    const q = first - i;
    return `${Math.floor(q / 4)}-${String((q % 4) * 3 + 1).padStart(2, "0")}-01`;
  });
}

export const quarterName = (quarter: string) =>
  `Q${Math.floor((Number(quarter.slice(5, 7)) - 1) / 3) + 1} ${quarter.slice(0, 4)}`;

/** True once today is past the quarter's last day. */
export function quarterEnded(quarter: string, today: string) {
  const [y, m] = quarter.split("-").map(Number);
  return today >= new Date(Date.UTC(y, m + 2, 1)).toISOString().slice(0, 10);
}
