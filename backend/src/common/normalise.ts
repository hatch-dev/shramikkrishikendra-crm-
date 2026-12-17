/**
 * Normalisation rules used by manual entry, Excel imports and WooCommerce sync (M3):
 * phone numbers to +91 E.164, state names to their official spelling, PIN codes to 6 digits.
 */

export const INDIAN_STATES = [
  'Andaman and Nicobar Islands',
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chandigarh',
  'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jammu and Kashmir',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Ladakh',
  'Lakshadweep',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Puducherry',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
] as const;

/** Common spellings, abbreviations and WooCommerce state codes mapped to the official name. */
const STATE_ALIASES: Record<string, string> = {
  // WooCommerce uses ISO-style codes for Indian states
  AN: 'Andaman and Nicobar Islands',
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CH: 'Chandigarh',
  CT: 'Chhattisgarh',
  CG: 'Chhattisgarh',
  DH: 'Dadra and Nagar Haveli and Daman and Diu',
  DN: 'Dadra and Nagar Haveli and Daman and Diu',
  DD: 'Dadra and Nagar Haveli and Daman and Diu',
  DL: 'Delhi',
  GA: 'Goa',
  GJ: 'Gujarat',
  HR: 'Haryana',
  HP: 'Himachal Pradesh',
  JK: 'Jammu and Kashmir',
  JH: 'Jharkhand',
  KA: 'Karnataka',
  KL: 'Kerala',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  MP: 'Madhya Pradesh',
  MH: 'Maharashtra',
  MN: 'Manipur',
  ML: 'Meghalaya',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OR: 'Odisha',
  OD: 'Odisha',
  PY: 'Puducherry',
  PB: 'Punjab',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TS: 'Telangana',
  TG: 'Telangana',
  TR: 'Tripura',
  UP: 'Uttar Pradesh',
  UK: 'Uttarakhand',
  UT: 'Uttarakhand',
  WB: 'West Bengal',
  // spellings seen in farmer registers
  PANJAB: 'Punjab',
  HARIYANA: 'Haryana',
  HARYANNA: 'Haryana',
  ORISSA: 'Odisha',
  PONDICHERRY: 'Puducherry',
  UTTARANCHAL: 'Uttarakhand',
  'UTTAR PARDESH': 'Uttar Pradesh',
  'MADHYA PARDESH': 'Madhya Pradesh',
  'HIMACHAL PARDESH': 'Himachal Pradesh',
  'ANDHRA PARDESH': 'Andhra Pradesh',
  MAHARASTRA: 'Maharashtra',
  MAHARASHTR: 'Maharashtra',
  GUJRAT: 'Gujarat',
  RAJSTHAN: 'Rajasthan',
  'NEW DELHI': 'Delhi',
  'NCT OF DELHI': 'Delhi',
  CHATTISGARH: 'Chhattisgarh',
  CHHATISGARH: 'Chhattisgarh',
  'JAMMU & KASHMIR': 'Jammu and Kashmir',
  'TAMILNADU': 'Tamil Nadu',
  'WEST BENGAL': 'West Bengal',
  'BENGAL': 'West Bengal',
};

const STATE_BY_UPPER = new Map(INDIAN_STATES.map((s) => [s.toUpperCase(), s]));

export function normaliseState(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  const upper = raw.toUpperCase().replace(/\s+/g, ' ').replace(/\.$/, '');
  return STATE_BY_UPPER.get(upper) ?? STATE_ALIASES[upper] ?? STATE_ALIASES[upper.replace(/\./g, '')] ?? null;
}

export interface PhoneResult {
  value: string | null; // +91XXXXXXXXXX
  valid: boolean;
  error?: string;
}

/**
 * Normalises an Indian mobile number. Accepts 10 digits, 0-prefixed 11 digits, 91-prefixed 12 digits
 * and +91 forms with spaces, dashes or brackets. Valid Indian mobiles start with 6, 7, 8 or 9.
 */
export function normalisePhone(input: unknown): PhoneResult {
  if (input === null || input === undefined || String(input).trim() === '') {
    return { value: null, valid: false, error: 'Mobile is empty' };
  }
  let digits = String(input).replace(/\.0+$/, '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  else if (digits.length === 13 && digits.startsWith('091')) digits = digits.slice(3);
  if (digits.length < 10) return { value: null, valid: false, error: 'Mobile too short' };
  if (digits.length > 10) return { value: null, valid: false, error: 'Mobile too long' };
  if (!/^[6-9]/.test(digits)) return { value: `+91${digits}`, valid: false, error: 'Not a valid Indian mobile number' };
  return { value: `+91${digits}`, valid: true };
}

export function normalisePincode(input: unknown): { value: string | null; error?: string } {
  if (input === null || input === undefined || String(input).trim() === '') return { value: null };
  const digits = String(input).replace(/\.0+$/, '').replace(/\D/g, '');
  if (digits.length !== 6 || digits.startsWith('0')) return { value: null, error: 'PIN must be 6 digits' };
  return { value: digits };
}

export function normaliseEmail(input: unknown): { value: string | null; error?: string } {
  if (input === null || input === undefined || String(input).trim() === '') return { value: null };
  const v = String(input).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return { value: null, error: 'Email is not valid' };
  return { value: v };
}

export function normaliseName(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  const v = String(input).replace(/\s+/g, ' ').trim();
  return v || null;
}

/** Display form: +91 98140 22xxx style grouping (no masking). */
export function formatMobile(e164: string | null | undefined): string {
  if (!e164) return '';
  const d = e164.replace(/^\+91/, '');
  return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : e164;
}

/** Lower-cased, letters-only name used for "name similar" duplicate matching. */
export function nameKey(name: string | null | undefined): string {
  return (name ?? '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when two names are probably the same person (same first token and similar overall). */
export function namesSimilar(a: string, b: string): boolean {
  const ka = nameKey(a);
  const kb = nameKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const [fa] = ka.split(' ');
  const [fb] = kb.split(' ');
  const fTol = Math.min((fa ?? '').length, (fb ?? '').length) >= 5 ? 2 : 1;
  if (fa !== fb && levenshtein(fa ?? '', fb ?? '') > fTol) return false;
  const dist = levenshtein(ka, kb);
  return dist <= Math.max(2, Math.floor(Math.max(ka.length, kb.length) * 0.25)) || ka.startsWith(kb) || kb.startsWith(ka);
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n]!;
}
