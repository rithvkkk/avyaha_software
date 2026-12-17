export function isValidYmd(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseYmdToUtcMs(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function formatUtcMsToYmd(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysYmd(dateStr: string, days: number): string {
  return formatUtcMsToYmd(parseYmdToUtcMs(dateStr) + days * 86_400_000);
}

export function diffDaysYmd(startYmd: string, endYmd: string): number {
  return Math.round((parseYmdToUtcMs(endYmd) - parseYmdToUtcMs(startYmd)) / 86_400_000);
}

export function getDayOfWeekYmd(dateStr: string): number {
  return new Date(parseYmdToUtcMs(dateStr)).getUTCDay(); // 0=Sun..6=Sat
}

export function eachNightYmd(checkInYmd: string, checkOutYmd: string): string[] {
  const nights: string[] = [];
  const count = diffDaysYmd(checkInYmd, checkOutYmd);
  for (let i = 0; i < count; i++) {
    nights.push(addDaysYmd(checkInYmd, i));
  }
  return nights;
}

export function eachDateInclusiveYmd(startYmd: string, endYmd: string): string[] {
  const dates: string[] = [];
  const count = diffDaysYmd(startYmd, endYmd);
  for (let i = 0; i <= count; i++) {
    dates.push(addDaysYmd(startYmd, i));
  }
  return dates;
}

// Cloud servers run in UTC, so "today" is always worked out in the business time zone.
const BUSINESS_TIME_ZONE = process.env.BUSINESS_TIME_ZONE || 'Asia/Kolkata';

export function todayYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/** Human-readable date and time in the business time zone, for printed documents. */
export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: BUSINESS_TIME_ZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
}

export function resolveDateFilterRange(
  preset?: string,
  customStart?: string,
  customEnd?: string
): { startDate: string; endDate: string; label: string } {
  const today = todayYmd();
  if (preset === 'today') {
    return { startDate: today, endDate: today, label: 'Today' };
  }
  if (preset === 'week') {
    const dow = getDayOfWeekYmd(today);
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const start = addDaysYmd(today, diffToMon);
    const end = addDaysYmd(start, 6);
    return { startDate: start, endDate: end, label: 'This Week' };
  }
  if (preset === 'year') {
    const year = today.slice(0, 4);
    return { startDate: `${year}-01-01`, endDate: `${year}-12-31`, label: 'This Year' };
  }
  if (preset === 'custom' && customStart && customEnd && isValidYmd(customStart) && isValidYmd(customEnd)) {
    const start = customStart <= customEnd ? customStart : customEnd;
    const end = customStart <= customEnd ? customEnd : customStart;
    return { startDate: start, endDate: end, label: `${start} to ${end}` };
  }
  // Default: This Month
  const ym = today.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    startDate: `${ym}-01`,
    endDate: `${ym}-${String(lastDay).padStart(2, '0')}`,
    label: 'This Month',
  };
}
