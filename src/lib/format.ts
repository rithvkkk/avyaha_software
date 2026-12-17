export function formatINR(amount: number | string | null | undefined, showDecimals = false): string {
  const num = Number(amount || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: showDecimals ? 2 : num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(num) ? num : 0);
}

export function formatDateDisplay(ymd: string | null | undefined): string {
  if (!ymd) return '-';
  if (!/^\d{4}-\d{2}-\d{2}/.test(ymd)) return ymd;
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function todayLocalYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysLocalYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function bookingStatusBadgeClass(status: string): string {
  switch (status) {
    case 'CONFIRMED':
      return 'bg-[#F7F1E1] text-[#8B6B1E] border-[#DFC78B]';
    case 'UPCOMING':
      return 'bg-[#EEF2F7] text-[#172438] border-[#C6D0DF]';
    case 'CHECKED_IN':
      return 'bg-[#1B5E3F] text-white border-[#14472F]';
    case 'CHECKED_OUT':
    case 'COMPLETED':
      return 'bg-[#E9E8E4] text-[#4A4A47] border-[#CFCFC9]';
    case 'CANCELLED':
      return 'bg-[#FBECEC] text-[#9E3A3A] border-[#E8C1C1]';
    case 'NO_SHOW':
      return 'bg-[#F5E9CC] text-[#7D5E18] border-[#DFC27E]';
    default:
      return 'bg-[#F4F4F2] text-[#5C5C59] border-[#DCDCD7]';
  }
}

export function paymentStatusBadgeClass(status: string): string {
  switch (status) {
    case 'FULLY_PAID':
      return 'bg-[#EAF5EE] text-[#1E6B43] border-[#BFE2CD]';
    case 'PARTIALLY_PAID':
      return 'bg-[#F7F1E1] text-[#8B6B1E] border-[#DFC78B]';
    case 'UNPAID':
      return 'bg-[#FBECEC] text-[#9E3A3A] border-[#E8C1C1]';
    case 'REFUND_DUE':
      return 'bg-[#F5E9CC] text-[#7D5E18] border-[#DFC27E]';
    case 'REFUNDED':
      return 'bg-[#EEF2F7] text-[#172438] border-[#C6D0DF]';
    default:
      return 'bg-[#F4F4F2] text-[#5C5C59] border-[#DCDCD7]';
  }
}

export function formatEnumLabel(val: string): string {
  return val
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
