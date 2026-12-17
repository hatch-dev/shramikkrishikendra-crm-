const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const inr1 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });

/** ₹84,300 */
export function money(v: number | string | null | undefined) {
  if (v === null || v === undefined || v === '') return '–';
  return `₹${inr.format(Number(v))}`;
}

/** Compact Indian units: ₹48.6 L, ₹4.41 Cr, ₹9,850 */
export function moneyShort(v: number | string | null | undefined) {
  if (v === null || v === undefined || v === '') return '–';
  const n = Number(v);
  const abs = Math.abs(n);
  if (abs >= 1e7) return `₹${(n / 1e7).toFixed(2).replace(/\.?0+$/, '')} Cr`;
  if (abs >= 1e5) return `₹${inr1.format(n / 1e5)} L`;
  return `₹${inr.format(n)}`;
}

export function num(v: number | null | undefined) {
  if (v === null || v === undefined) return '–';
  return inr.format(v);
}

export function pct(v: number | null | undefined, digits = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  return `${v.toFixed(digits)}%`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = MONTHS;

/** 02 Dec 2026 */
export function date(v: string | Date | null | undefined) {
  if (!v) return '–';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '–';
  return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** 16 Dec, 10:40 am */
export function dateTime(v: string | Date | null | undefined, withYear = false) {
  if (!v) return '–';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '–';
  let h = d.getHours();
  const ampm = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ''}, ${h}:${String(d.getMinutes()).padStart(2, '0')} ${ampm}`;
}

export function time(v: string | Date | null | undefined) {
  if (!v) return '–';
  const d = new Date(v);
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

/** 2 min ago, 1 h ago, 3 days ago */
export function ago(v: string | Date | null | undefined) {
  if (!v) return 'never';
  const s = Math.round((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return date(v);
}

/** yyyy-mm-dd for <input type="date"> */
export function isoDay(d: Date) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${num(n)} ${n === 1 ? one : many}`;
}

export function initials(name: string | null | undefined) {
  return (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}
