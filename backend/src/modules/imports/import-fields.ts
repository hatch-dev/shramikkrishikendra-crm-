/**
 * Pure helpers for Excel / CSV imports (M3): the mappable field catalogue, header synonyms
 * (including Hindi / Punjabi transliterations used in farmer registers), a CSV parser and
 * per-row normalisation. No database access here, so it is unit-tested directly.
 */
import { formatMobile, normaliseEmail, normaliseName, normalisePhone, normalisePincode, normaliseState } from '../../common/normalise.js';

export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  help?: string;
}

/** Built-in CRM fields a file column can map to. Custom fields map as `custom:<key>`. */
export const IMPORT_FIELDS: ImportField[] = [
  { key: 'fullName', label: 'Full name', required: true },
  { key: 'mobile', label: 'Mobile number', required: true, help: 'Normalised to +91' },
  { key: 'email', label: 'Email' },
  { key: 'address', label: 'Address' },
  { key: 'city', label: 'City / village' },
  { key: 'district', label: 'District' },
  { key: 'state', label: 'State', help: 'Spellings and codes are normalised (Panjab → Punjab)' },
  { key: 'pincode', label: 'PIN code' },
  { key: 'country', label: 'Country' },
  { key: 'cropTypes', label: 'Crop type', help: 'Comma-separated; Gehu → Wheat, Dhan → Paddy' },
  { key: 'tags', label: 'Tags', help: 'Comma-separated' },
  { key: 'note', label: 'Internal note' },
];

export const BUILTIN_KEYS = new Set(IMPORT_FIELDS.map((f) => f.key));
export const UPDATABLE_FIELDS = ['fullName', 'email', 'address', 'city', 'district', 'state', 'pincode', 'country', 'cropTypes', 'tags'] as const;

/** Header synonyms, compared after lower-casing and removing everything but letters and digits. */
const SYNONYMS: Record<string, string[]> = {
  fullName: ['name', 'fullname', 'customername', 'customer', 'kisanname', 'kisan', 'farmername', 'farmer', 'naam', 'kisankanaam', 'nam', 'buyername', 'contactname'],
  mobile: ['mobile', 'mobileno', 'mobilenumber', 'phone', 'phoneno', 'phonenumber', 'contact', 'contactno', 'contactnumber', 'whatsapp', 'whatsappno', 'whatsappnumber', 'mob', 'mobno', 'cell', 'number', 'phonemobile'],
  email: ['email', 'emailid', 'emailaddress', 'mail', 'email1'],
  address: ['address', 'fulladdress', 'pata', 'addressline', 'address1', 'streetaddress'],
  city: ['city', 'village', 'cityvillage', 'villagecity', 'gaon', 'gaav', 'gram', 'pind', 'town', 'tehsilvillage'],
  district: ['district', 'zila', 'zilla', 'jila', 'jilla', 'dist', 'districtname'],
  state: ['state', 'rajya', 'pradesh', 'statename', 'province'],
  pincode: ['pin', 'pincode', 'pinno', 'postalcode', 'postcode', 'zip', 'zipcode'],
  country: ['country', 'desh'],
  cropTypes: ['crop', 'crops', 'croptype', 'croptypes', 'fasal', 'fasalen', 'mainCrop', 'maincrop'],
  tags: ['tag', 'tags', 'label', 'labels', 'segment'],
  note: ['remarks', 'remark', 'notes', 'note', 'comment', 'comments', 'tippani', 'internalnote'],
};

export function headerKey(h: string): string {
  return String(h ?? '')
    .toLowerCase()
    .replace(/\*/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export interface CustomFieldDef {
  key: string;
  label: string;
  type: 'TEXT' | 'NUMBER' | 'SELECT' | 'MULTI_SELECT' | 'DATE';
  options: string[];
}

/** Suggests a CRM field for each header; each target is used at most once. */
export function suggestMapping(headers: string[], customFields: CustomFieldDef[] = []): Record<string, string> {
  const used = new Set<string>();
  const out: Record<string, string> = {};
  for (const h of headers) {
    const k = headerKey(h);
    let target = 'ignore';
    for (const [field, syns] of Object.entries(SYNONYMS)) {
      if (!used.has(field) && syns.map((s) => s.toLowerCase()).includes(k)) {
        target = field;
        break;
      }
    }
    if (target === 'ignore') {
      const cf = customFields.find((c) => headerKey(c.key) === k || headerKey(c.label) === k);
      if (cf && cf.key !== 'crop_type' && !used.has(`custom:${cf.key}`)) target = `custom:${cf.key}`;
      else if (cf?.key === 'crop_type' && !used.has('cropTypes')) target = 'cropTypes';
    }
    if (target !== 'ignore') used.add(target);
    out[h] = target;
  }
  return out;
}

/** Validates a mapping; returns user-facing problems (empty when it can be used). */
export function mappingProblems(mapping: Record<string, string>, headers: string[], customKeys: string[]): string[] {
  const problems: string[] = [];
  const targets = Object.values(mapping).filter((t) => t !== 'ignore');
  if (!targets.includes('mobile')) problems.push('Mobile must be mapped before you can continue.');
  if (!targets.includes('fullName')) problems.push('Full name must be mapped before you can continue.');
  const seen = new Set<string>();
  for (const t of targets) {
    if (t === 'note' || t === 'tags') continue; // several columns may feed notes or tags
    if (seen.has(t)) problems.push(`Two columns are mapped to the same field (${labelFor(t)}).`);
    seen.add(t);
  }
  for (const [h, t] of Object.entries(mapping)) {
    if (!headers.includes(h)) problems.push(`Column "${h}" is not in the file.`);
    if (t === 'ignore') continue;
    if (t.startsWith('custom:')) {
      if (!customKeys.includes(t.slice(7))) problems.push(`Custom field "${t.slice(7)}" does not exist.`);
    } else if (!BUILTIN_KEYS.has(t)) {
      problems.push(`Unknown CRM field "${t}".`);
    }
  }
  return problems;
}

export function labelFor(target: string): string {
  if (target.startsWith('custom:')) return target.slice(7);
  return IMPORT_FIELDS.find((f) => f.key === target)?.label ?? target;
}

/** Crop names commonly written in Hindi / Punjabi transliteration. */
const CROP_ALIASES: Record<string, string> = {
  gehu: 'Wheat',
  gehun: 'Wheat',
  gahu: 'Wheat',
  kanak: 'Wheat',
  wheat: 'Wheat',
  dhan: 'Paddy',
  dhaan: 'Paddy',
  chawal: 'Paddy',
  jhona: 'Paddy',
  paddy: 'Paddy',
  rice: 'Paddy',
  kapas: 'Cotton',
  narma: 'Cotton',
  cotton: 'Cotton',
  ganna: 'Sugarcane',
  sugarcane: 'Sugarcane',
  sarson: 'Mustard',
  sarso: 'Mustard',
  mustard: 'Mustard',
  makka: 'Maize',
  makki: 'Maize',
  maize: 'Maize',
  bajra: 'Bajra',
  jowar: 'Jowar',
  chana: 'Gram',
  gram: 'Gram',
  soyabean: 'Soybean',
  soybean: 'Soybean',
  aloo: 'Potato',
  potato: 'Potato',
  moong: 'Moong',
  sabzi: 'Vegetables',
  vegetables: 'Vegetables',
};

export function normaliseCrop(v: string): string {
  const k = v.trim().toLowerCase().replace(/[^a-z]/g, '');
  if (CROP_ALIASES[k]) return CROP_ALIASES[k]!;
  const t = v.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

export function splitList(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  return String(v)
    .split(/[,;|/]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface NormalisedRow {
  fullName: string | null;
  mobile: string | null;
  mobileValid: boolean;
  email: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  country: string | null;
  cropTypes: string[];
  tags: string[];
  notes: string[];
  customFields: Record<string, unknown>;
}

export interface RowCheck {
  normalized: NormalisedRow;
  errors: string[];
  /** before → after changes made by normalisation, shown in the preview */
  changes: string[];
}

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s || null;
}

function titleCase(s: string | null): string | null {
  if (!s) return s;
  return s.replace(/\S+/g, (w) => (w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w));
}

/** Maps one raw row with the column mapping and normalises phone, state, PIN, email and crops. */
export function checkRow(raw: Record<string, unknown>, mapping: Record<string, string>, customFields: CustomFieldDef[] = []): RowCheck {
  const values: Record<string, unknown[]> = {};
  for (const [header, target] of Object.entries(mapping)) {
    if (target === 'ignore') continue;
    (values[target] ??= []).push(raw[header]);
  }
  const first = (k: string) => {
    const list = values[k];
    return list ? (list.find((v) => text(v) !== null) ?? null) : null;
  };
  const errors: string[] = [];
  const changes: string[] = [];

  const fullName = normaliseName(first('fullName'));
  if (!fullName) errors.push('Name is empty');

  const rawMobile = text(first('mobile'));
  const phone = normalisePhone(rawMobile);
  if (!phone.valid) errors.push(rawMobile ? (phone.error ?? 'Mobile is not valid') : 'Mobile is empty');
  else if (rawMobile !== phone.value && rawMobile !== formatMobile(phone.value)) changes.push(`${rawMobile} → ${formatMobile(phone.value)}`);

  const rawEmail = text(first('email'));
  const email = normaliseEmail(rawEmail);
  if (email.error) errors.push(email.error);

  const rawState = text(first('state'));
  let state: string | null = null;
  if (rawState) {
    state = normaliseState(rawState);
    if (!state) errors.push(`State "${rawState}" not recognised`);
    else if (state !== rawState) changes.push(`${rawState} → ${state}`);
  }

  const rawPin = text(first('pincode'));
  const pin = normalisePincode(rawPin);
  if (pin.error) errors.push(pin.error);

  const cropRaw = (values.cropTypes ?? []).flatMap(splitList);
  const cropTypes = [...new Set(cropRaw.map(normaliseCrop))];
  const cropChanged = cropRaw.filter((c) => normaliseCrop(c) !== c);
  if (cropChanged.length) changes.push(`${cropRaw.join(', ')} → ${cropTypes.join(', ')}`);

  const customOut: Record<string, unknown> = {};
  for (const def of customFields) {
    const v = first(`custom:${def.key}`);
    const t = text(v);
    if (t === null) continue;
    if (def.type === 'NUMBER') {
      const n = Number(t.replace(/,/g, ''));
      if (Number.isNaN(n)) errors.push(`${def.label} must be a number`);
      else customOut[def.key] = n;
    } else if (def.type === 'MULTI_SELECT') {
      customOut[def.key] = splitList(t);
    } else if (def.type === 'DATE') {
      const d = v instanceof Date ? v : new Date(t);
      if (Number.isNaN(d.getTime())) errors.push(`${def.label} must be a date`);
      else customOut[def.key] = d.toISOString().slice(0, 10);
    } else {
      customOut[def.key] = t;
    }
  }

  return {
    normalized: {
      fullName: titleCase(fullName),
      mobile: phone.valid ? phone.value : null,
      mobileValid: phone.valid,
      email: email.value,
      address: text(first('address')),
      city: titleCase(text(first('city'))),
      district: titleCase(text(first('district'))),
      state,
      pincode: pin.value,
      country: text(first('country')),
      cropTypes,
      tags: [...new Set((values.tags ?? []).flatMap(splitList))],
      notes: (values.note ?? []).map(text).filter((s): s is string => Boolean(s)),
      customFields: customOut,
    },
    errors,
    changes,
  };
}

/** RFC 4180 CSV parser (quotes, escaped quotes, CRLF, embedded newlines). Detects , ; or tab. */
export function parseCsv(input: string): string[][] {
  const textIn = input.replace(/^﻿/, '');
  const firstLine = textIn.split(/\r?\n/, 1)[0] ?? '';
  const counts = { ',': (firstLine.match(/,/g) ?? []).length, ';': (firstLine.match(/;/g) ?? []).length, '\t': (firstLine.match(/\t/g) ?? []).length };
  const delim = (Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[1] ?? 0) > 0 ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0]![0] : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < textIn.length; i++) {
    const c = textIn[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (textIn[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') inQuotes = true;
    else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && textIn[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/** Converts header + data rows into objects keyed by header; de-duplicates blank/repeated headers. */
export function rowsToObjects(table: unknown[][]): { headers: string[]; rows: Record<string, unknown>[] } {
  const [head = [], ...data] = table;
  const headers: string[] = [];
  head.forEach((h, i) => {
    let name = String(h ?? '').trim() || `Column ${i + 1}`;
    let n = 2;
    while (headers.includes(name)) name = `${String(h ?? '').trim() || `Column ${i + 1}`} (${n++})`;
    headers.push(name);
  });
  const rows = data
    .filter((r) => r.some((v) => v !== null && v !== undefined && String(v).trim() !== ''))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? null])));
  return { headers, rows };
}
