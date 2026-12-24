const DAY_MS = 86_400_000;

/** Local date as YYYY-MM-DD. */
export function toLocalIsoDate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 09:00 on the next weekday after `now`, in the format `datetime-local` inputs use. */
export function nextWorkingMorning(now: Date): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${toLocalIsoDate(d)}T09:00`;
}

export type DueState = 'overdue' | 'today' | 'soon' | 'later';

/** Readable due date plus how urgent it is. `due` is a YYYY-MM-DD calendar date. */
export function describeDue(due: string, now: Date): { label: string; state: DueState } {
  const [y, m, d] = due.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return { label: due, state: 'later' };
  const dueUtc = Date.UTC(y, m - 1, d);
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((dueUtc - todayUtc) / DAY_MS);
  if (days < 0) return { label: `${-days} day${days === -1 ? '' : 's'} overdue`, state: 'overdue' };
  if (days === 0) return { label: 'Due today', state: 'today' };
  if (days === 1) return { label: 'Due tomorrow', state: 'soon' };
  const label = new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(y !== now.getFullYear() ? { year: 'numeric' as const } : {}),
  });
  return { label: `Due ${label}`, state: days <= 3 ? 'soon' : 'later' };
}

/** Weekly series with the missing weeks put back as null, so a gap reads as a gap. */
export function fillMissingWeeks<T extends { week_start: string }>(
  weeks: readonly T[],
): Array<{ week_start: string; row: T | null }> {
  const sorted = [...weeks].sort((a, b) => a.week_start.localeCompare(b.week_start));
  const out: Array<{ week_start: string; row: T | null }> = [];
  for (const row of sorted) {
    const prev = out[out.length - 1];
    if (prev) {
      let cursor = Date.parse(`${prev.week_start}T00:00:00Z`) + 7 * DAY_MS;
      const target = Date.parse(`${row.week_start}T00:00:00Z`);
      while (cursor < target) {
        out.push({ week_start: new Date(cursor).toISOString().slice(0, 10), row: null });
        cursor += 7 * DAY_MS;
      }
    }
    out.push({ week_start: row.week_start, row });
  }
  return out;
}
