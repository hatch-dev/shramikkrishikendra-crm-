import { describe, expect, it } from 'vitest';
import { checkRow, mappingProblems, normaliseCrop, parseCsv, rowsToObjects, splitList, suggestMapping, type CustomFieldDef } from '../../src/modules/imports/import-fields.js';

const CUSTOM: CustomFieldDef[] = [
  { key: 'crop_type', label: 'Crop type', type: 'MULTI_SELECT', options: [] },
  { key: 'land_holding', label: 'Land holding (acres)', type: 'NUMBER', options: [] },
  { key: 'preferred_language', label: 'Preferred language', type: 'SELECT', options: [] },
];

describe('suggestMapping', () => {
  it('maps English and Hindi/Punjabi headers', () => {
    const m = suggestMapping(['Kisan Name', 'Phone No.', 'Village', 'Zila', 'Rajya', 'Pin', 'Fasal', 'Remarks', 'Random']);
    expect(m).toEqual({
      'Kisan Name': 'fullName',
      'Phone No.': 'mobile',
      Village: 'city',
      Zila: 'district',
      Rajya: 'state',
      Pin: 'pincode',
      Fasal: 'cropTypes',
      Remarks: 'note',
      Random: 'ignore',
    });
  });
  it('uses each CRM field once', () => {
    const m = suggestMapping(['Mobile', 'WhatsApp']);
    expect(m).toEqual({ Mobile: 'mobile', WhatsApp: 'ignore' });
  });
  it('maps custom fields by key or label, and crop_type to crop types', () => {
    const m = suggestMapping(['Name', 'Mobile', 'land_holding', 'Preferred language', 'Crop type'], CUSTOM);
    expect(m['land_holding']).toBe('custom:land_holding');
    expect(m['Preferred language']).toBe('custom:preferred_language');
    expect(m['Crop type']).toBe('cropTypes');
  });
});

describe('mappingProblems', () => {
  const headers = ['Name', 'Mobile', 'Other'];
  it('accepts a valid mapping', () => expect(mappingProblems({ Name: 'fullName', Mobile: 'mobile', Other: 'ignore' }, headers, [])).toEqual([]));
  it('requires mobile and name', () => {
    expect(mappingProblems({ Name: 'fullName', Mobile: 'ignore' }, headers, [])).toContain('Mobile must be mapped before you can continue.');
    expect(mappingProblems({ Name: 'ignore', Mobile: 'mobile' }, headers, [])).toContain('Full name must be mapped before you can continue.');
  });
  it('rejects the same field twice, but allows several note columns', () => {
    expect(mappingProblems({ Name: 'fullName', Mobile: 'mobile', Other: 'mobile' }, headers, []).join()).toMatch(/same field/);
    expect(mappingProblems({ Name: 'fullName', Mobile: 'mobile', Other: 'note' }, headers, [])).toEqual([]);
  });
  it('rejects unknown fields, missing columns and missing custom fields', () => {
    const p = mappingProblems({ Name: 'fullName', Mobile: 'mobile', Other: 'custom:nope', Gone: 'shoeSize' }, headers, ['land_holding']);
    expect(p).toContain('Custom field "nope" does not exist.');
    expect(p).toContain('Column "Gone" is not in the file.');
    expect(p).toContain('Unknown CRM field "shoeSize".');
  });
});

describe('checkRow', () => {
  const mapping = { Name: 'fullName', Mobile: 'mobile', Email: 'email', State: 'state', Pin: 'pincode', Crop: 'cropTypes', Village: 'city', Acres: 'custom:land_holding', Note1: 'note', Note2: 'note', Tags: 'tags' };
  it('normalises a good row and records the changes', () => {
    const r = checkRow({ Name: 'gurpreet SINGH', Mobile: '9915008123', Email: ' G@Example.com ', State: 'Panjab', Pin: '141401', Crop: 'Gehu, Dhan', Village: 'khanna', Acres: '12', Note1: 'Met at mela', Note2: '', Tags: 'Mela; VIP' }, mapping, CUSTOM);
    expect(r.errors).toEqual([]);
    expect(r.normalized).toMatchObject({
      fullName: 'Gurpreet Singh',
      mobile: '+919915008123',
      mobileValid: true,
      email: 'g@example.com',
      state: 'Punjab',
      pincode: '141401',
      city: 'Khanna',
      cropTypes: ['Wheat', 'Paddy'],
      tags: ['Mela', 'VIP'],
      notes: ['Met at mela'],
      customFields: { land_holding: 12 },
    });
    expect(r.changes).toContain('9915008123 → +91 99150 08123');
    expect(r.changes).toContain('Panjab → Punjab');
  });
  it('reports every problem on a bad row', () => {
    const r = checkRow({ Name: '', Mobile: '98140 22', Email: 'nope@', State: 'Atlantis', Pin: '1414', Acres: 'many' }, mapping, CUSTOM);
    expect(r.errors).toEqual(expect.arrayContaining(['Name is empty', 'Mobile too short', 'State "Atlantis" not recognised', 'Land holding (acres) must be a number']));
    expect(r.errors.some((e) => /PIN/.test(e))).toBe(true);
    expect(r.errors.some((e) => /[Ee]mail/.test(e))).toBe(true);
    expect(r.normalized.mobile).toBeNull();
  });
  it('treats state and PIN as optional', () => {
    const r = checkRow({ Name: 'Ram Lal', Mobile: '+91 98765 43210' }, mapping, CUSTOM);
    expect(r.errors).toEqual([]);
    expect(r.normalized.state).toBeNull();
    expect(r.normalized.pincode).toBeNull();
  });
  it('says the mobile is empty when missing', () => expect(checkRow({ Name: 'Ram Lal' }, mapping).errors).toContain('Mobile is empty'));
});

describe('crops and lists', () => {
  it.each([
    ['Gehu', 'Wheat'],
    ['kanak', 'Wheat'],
    ['DHAN', 'Paddy'],
    ['Kapas', 'Cotton'],
    ['sarson', 'Mustard'],
    ['lychee', 'Lychee'],
  ])('normaliseCrop(%s) = %s', (a, b) => expect(normaliseCrop(a)).toBe(b));
  it('splits on , ; | /', () => expect(splitList('a, b;c|d / e')).toEqual(['a', 'b', 'c', 'd', 'e']));
});

describe('parseCsv', () => {
  it('handles BOM, quotes, escaped quotes, CRLF and embedded newlines', () => {
    const csv = '﻿Name,Mobile,Address\r\n"Singh, Gurpreet",9915008123,"VPO ""Khanna""\nLudhiana"\r\nRam,9876543210,\r\n\r\n';
    expect(parseCsv(csv)).toEqual([
      ['Name', 'Mobile', 'Address'],
      ['Singh, Gurpreet', '9915008123', 'VPO "Khanna"\nLudhiana'],
      ['Ram', '9876543210', ''],
    ]);
  });
  it('detects semicolon and tab delimiters', () => {
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('rowsToObjects', () => {
  it('names blank headers, de-duplicates repeats and drops empty rows', () => {
    const { headers, rows } = rowsToObjects([
      ['Name', '', 'Name'],
      ['A', 'x', 'B'],
      ['', null, '  '],
      ['C'],
    ]);
    expect(headers).toEqual(['Name', 'Column 2', 'Name (2)']);
    expect(rows).toEqual([
      { Name: 'A', 'Column 2': 'x', 'Name (2)': 'B' },
      { Name: 'C', 'Column 2': null, 'Name (2)': null },
    ]);
  });
});

describe('checkRow change notes', () => {
  it('does not report a change when the mobile is already in display format', () => {
    const r = checkRow({ Name: 'Ram Lal', Mobile: '+91 98765 11223' }, { Name: 'fullName', Mobile: 'mobile' });
    expect(r.normalized.mobile).toBe('+919876511223');
    expect(r.changes).toEqual([]);
  });
});
