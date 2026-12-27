export function todayStr(): string {
  return formatYMD(new Date());
}

export function formatYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseYMD(ymd: string): Date {
  const parts = ymd.split("-").map(Number);
  return new Date(parts[0] || 1970, (parts[1] || 1) - 1, parts[2] || 1);
}

export function shiftDays(ymd: string, delta: number): string {
  const d = parseYMD(ymd);
  d.setDate(d.getDate() + delta);
  return formatYMD(d);
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function formatDateFriendly(ymd: string): string {
  const today = todayStr();
  const d = parseYMD(ymd);
  const wd = WEEKDAYS[d.getDay()];
  if (ymd === today) return `今天 · ${ymd} (${wd})`;
  if (ymd === shiftDays(today, -1)) return `昨天 · ${ymd} (${wd})`;
  if (ymd === shiftDays(today, 1)) return `明天 · ${ymd} (${wd})`;
  return `${ymd} (${wd})`;
}

/** Returns Monday..Sunday date range for the week containing ymd. */
export function getWeekRange(ymd: string): { start: string; end: string; label: string; key: string } {
  const d = parseYMD(ymd);
  const day = d.getDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diffToMon);
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  const start = formatYMD(mon);
  const end = formatYMD(sun);
  return {
    start,
    end,
    label: `${start.slice(5)} ~ ${end.slice(5)}`,
    key: `week:${start}`,
  };
}

export function getMonthRange(year: number, monthIndex: number): { start: string; end: string; label: string; key: string } {
  const first = new Date(year, monthIndex, 1);
  const last = new Date(year, monthIndex + 1, 0);
  const mm = String(monthIndex + 1).padStart(2, "0");
  return {
    start: formatYMD(first),
    end: formatYMD(last),
    label: `${year}年${monthIndex + 1}月`,
    key: `month:${year}-${mm}`,
  };
}

export interface CalendarCell {
  date: string;
  day: number;
  inMonth: boolean;
}

/** Returns 42 cells (Mon..Sun) for the calendar month view. */
export function buildMonthGrid(year: number, monthIndex: number): CalendarCell[] {
  const first = new Date(year, monthIndex, 1);
  const dow = first.getDay();
  const lead = dow === 0 ? 6 : dow - 1;
  const start = new Date(year, monthIndex, 1 - lead);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const cur = new Date(start);
    cur.setDate(start.getDate() + i);
    cells.push({
      date: formatYMD(cur),
      day: cur.getDate(),
      inMonth: cur.getMonth() === monthIndex,
    });
  }
  return cells;
}

export interface YearHeatmapCell {
  date: string;
  inYear: boolean;
}

export interface YearHeatmapData {
  weeks: YearHeatmapCell[][];
  monthLabels: Array<{ col: number; label: string }>;
}

/** Builds a GitHub-style 7-row (Mon..Sun) x ~53-week matrix for the given calendar year. */
export function buildYearHeatmap(year: number): YearHeatmapData {
  const jan1 = new Date(year, 0, 1);
  const dec31 = new Date(year, 11, 31);
  const startDow = jan1.getDay();
  const lead = startDow === 0 ? 6 : startDow - 1;
  const start = new Date(year, 0, 1 - lead);

  const endDow = dec31.getDay();
  const trail = endDow === 0 ? 0 : 7 - endDow;
  const end = new Date(year, 11, 31 + trail);

  const weeks: YearHeatmapCell[][] = [];
  const monthLabels: Array<{ col: number; label: string }> = [];
  const seenMonth = new Set<number>();

  const cur = new Date(start);
  let col = 0;
  while (cur <= end) {
    const week: YearHeatmapCell[] = [];
    for (let row = 0; row < 7; row++) {
      const inYear = cur.getFullYear() === year;
      const m = cur.getMonth();
      if (inYear && !seenMonth.has(m) && cur.getDate() <= 7) {
        seenMonth.add(m);
        monthLabels.push({ col, label: `${m + 1}月` });
      }
      week.push({
        date: formatYMD(cur),
        inYear,
      });
      cur.setDate(cur.getDate() + 1);
    }
    weeks.push(week);
    col++;
  }

  return { weeks, monthLabels };
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatTimeShort(iso: string): string {
  if (!iso) return "从未检查";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${formatYMD(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
