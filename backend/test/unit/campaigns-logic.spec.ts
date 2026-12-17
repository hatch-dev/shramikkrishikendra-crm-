import { describe, expect, it } from 'vitest';
import { classifyProviderError, isOptOutReply, nextRecipientStatus, providerStatus, tierLimit } from '../../src/modules/whatsapp/wa-status.js';
import { firstName, mappingProblems, renderBody, renderVariables, type VariableSpec } from '../../src/modules/campaigns/variables.js';
import { canDo, funnel, tierCheck } from '../../src/modules/campaigns/status.js';
import { parseTemplate } from '../../src/modules/whatsapp/provider.js';

describe('recipient status progression', () => {
  it('moves forward only', () => {
    expect(nextRecipientStatus('SUBMITTED', 'SENT')).toBe('SENT');
    expect(nextRecipientStatus('SENT', 'READ')).toBe('READ');
    expect(nextRecipientStatus('READ', 'SENT')).toBeNull();
    expect(nextRecipientStatus('DELIVERED', 'DELIVERED')).toBeNull();
  });
  it('failure applies before delivery only', () => {
    expect(nextRecipientStatus('SUBMITTED', 'FAILED')).toBe('FAILED');
    expect(nextRecipientStatus('DELIVERED', 'FAILED')).toBeNull();
    expect(nextRecipientStatus('SENT', 'REJECTED')).toBe('REJECTED');
  });
  it('a later delivery wins over an earlier failure; cancelled stays cancelled', () => {
    expect(nextRecipientStatus('FAILED', 'DELIVERED')).toBe('DELIVERED');
    expect(nextRecipientStatus('CANCELLED', 'SENT')).toBeNull();
  });
  it('maps provider statuses', () => {
    expect(providerStatus('delivered')).toBe('DELIVERED');
    expect(providerStatus('deleted')).toBeNull();
  });
});

describe('provider error classification', () => {
  it.each([
    [131026, 'FAILED', false, 'Number is not on WhatsApp'],
    [131049, 'REJECTED', false, 'Provider: marketing message limit for this user'],
    [130429, 'FAILED', true, 'Provider rate limit reached'],
    [131053, 'FAILED', true, 'Media error'],
    [132001, 'FAILED', false, 'Template does not exist in this language'],
    [368, 'REJECTED', false, 'Provider: blocked business'],
  ])('%s', (code, status, retryable, reason) => {
    expect(classifyProviderError(code)).toEqual({ status, retryable, reason });
  });
  it('unknown codes are permanent and keep the provider title', () => {
    expect(classifyProviderError(999999, 'Something odd')).toEqual({ status: 'FAILED', retryable: false, reason: 'Provider: Something odd' });
  });
});

describe('opt-out replies and tiers', () => {
  const kw = ['STOP', 'Stop promotions', 'BAND'];
  it('matches keywords case-insensitively and exactly', () => {
    expect(isOptOutReply(' stop ', kw)).toBe(true);
    expect(isOptOutReply('band', kw)).toBe(true);
    expect(isOptOutReply('STOP PROMOTIONS', kw)).toBe(true);
    expect(isOptOutReply('please stop by the shop', kw)).toBe(false);
    expect(isOptOutReply('', kw)).toBe(false);
  });
  it('reads messaging tiers', () => {
    expect(tierLimit('TIER_1K')).toBe(1000);
    expect(tierLimit('TIER_100K')).toBe(100000);
    expect(tierLimit(null)).toBeNull();
    expect(tierCheck(900, 1000)).toBe('warn');
    expect(tierCheck(1200, 1000)).toBe('fail');
    expect(tierCheck(10, null)).toBe('unknown');
  });
});

describe('variables', () => {
  const specs: VariableSpec[] = [
    { index: 1, target: 'body', source: 'customer.first_name', fallback: 'Kisan ji' },
    { index: 2, target: 'body', source: 'customer.district' },
    { index: 1, target: 'button', buttonIndex: 0, source: 'product_link', value: 'wheat-hd3086' },
  ];
  it('greets by first name, skipping honorifics', () => {
    expect(firstName('Sh. Harjit Singh')).toBe('Harjit');
    expect(firstName('Asha Devi')).toBe('Asha');
  });
  it('renders values, fallbacks and empties', () => {
    const r = renderVariables(specs, { fullName: '', district: null }, 2);
    expect(r.body).toEqual(['Kisan ji', '']);
    expect(r.empty).toEqual(['{{2}}']);
    expect(r.buttons).toEqual([{ index: 0, text: 'wheat-hd3086' }]);
    expect(renderBody('Namaste {{1}} from {{2}}', ['Harjit', ''])).toBe('Namaste Harjit from {{2}}');
  });
  it('reports incomplete mappings', () => {
    const t = { variableCount: 3, buttons: [{ type: 'URL', dynamicUrl: true }] };
    expect(mappingProblems(specs, t)).toEqual(['Variable {{3}} is not mapped.']);
    expect(mappingProblems([], { variableCount: 0, buttons: [{ dynamicUrl: true }] })).toEqual(['The link in button 1 needs a value.']);
    expect(mappingProblems([{ index: 1, target: 'body', source: 'static', value: ' ' }], { variableCount: 1, buttons: [] })).toEqual(['Variable {{1}} needs a value.']);
  });
  it('parses provider templates', () => {
    const t = parseTemplate({ id: '9', name: 'rabi_offer', language: 'hi', category: 'marketing', status: 'approved', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Hi {{1}}, {{2}} and {{1}}' }, { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Buy', url: 'https://x.in/{{1}}' }] }] });
    expect(t).toMatchObject({ category: 'MARKETING', status: 'APPROVED', headerType: 'IMAGE', variableCount: 2 });
    expect(t.buttons[0]).toMatchObject({ dynamicUrl: true });
  });
});

describe('campaign status rules and funnel', () => {
  it('allows actions by status', () => {
    expect(canDo('DRAFT', 'submit')).toBe(true);
    expect(canDo('PENDING_APPROVAL', 'edit')).toBe(false);
    expect(canDo('REJECTED', 'edit')).toBe(true);
    expect(canDo('COMPLETED', 'cancel')).toBe(false);
    expect(canDo('SENDING', 'pause')).toBe(true);
    expect(canDo('PAUSED', 'resume')).toBe(true);
  });
  it('builds a cumulative funnel', () => {
    const f = funnel({ READ: 2, DELIVERED: 3, SENT: 1, FAILED: 4, QUEUED: 5 });
    expect(f).toMatchObject({ total: 15, read: 2, delivered: 5, sent: 6, submitted: 10, failed: 4, queued: 5 });
    expect(f.deliveryRate).toBe(83.3);
    expect(f.readRate).toBe(40);
  });
});
