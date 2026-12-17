import { describe, expect, it } from 'vitest';
import { namesSimilar, normalisePhone, normalisePincode, normaliseState } from '../../src/common/normalise.js';

describe('normalisePhone', () => {
  it.each([
    ['9915008123', '+919915008123'],
    ['099150 08123', '+919915008123'],
    ['+91 99150-08123', '+919915008123'],
    ['919915008123', '+919915008123'],
    ['9915008123.0', '+919915008123'],
  ])('normalises %s', (input, expected) => {
    expect(normalisePhone(input)).toEqual({ value: expected, valid: true });
  });
  it('rejects short numbers', () => expect(normalisePhone('98140 22').error).toBe('Mobile too short'));
  it('rejects numbers that cannot be Indian mobiles', () => expect(normalisePhone('1234567890').valid).toBe(false));
});

describe('normaliseState', () => {
  it.each([
    ['Panjab', 'Punjab'],
    ['PB', 'Punjab'],
    ['Hariyana', 'Haryana'],
    ['uttar pradesh', 'Uttar Pradesh'],
    ['MH', 'Maharashtra'],
  ])('%s → %s', (i, o) => expect(normaliseState(i)).toBe(o));
  it('returns null for unknown values', () => expect(normaliseState('Atlantis')).toBeNull());
});

describe('normalisePincode', () => {
  it('accepts 6 digits', () => expect(normalisePincode('141401').value).toBe('141401'));
  it('rejects 5 digits', () => expect(normalisePincode('14140').error).toBe('PIN must be 6 digits'));
});

describe('namesSimilar', () => {
  it('matches spelling variants', () => expect(namesSimilar('Harjit Kaur', 'Harjeet Kaur')).toBe(true));
  it('matches initials prefix', () => expect(namesSimilar('Gurpreet Singh', 'Gurpreet S')).toBe(true));
  it('does not match different people', () => expect(namesSimilar('Anil Patil', 'Sunita Devi')).toBe(false));
});
