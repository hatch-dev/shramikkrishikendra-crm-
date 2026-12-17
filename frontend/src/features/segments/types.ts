/** Segment rule JSON and API shapes (backend/src/modules/segments). */

export type Combinator = 'and' | 'or';

export interface Condition {
  /** Client-only key for React lists; stripped before sending. */
  key: string;
  field: string;
  op: string;
  value?: unknown;
}

export interface Group {
  key: string;
  combinator: Combinator;
  conditions: Condition[];
}

export interface Rules {
  combinator: Combinator;
  groups: Group[];
}

export interface RulesJson {
  combinator: Combinator;
  groups: { combinator: Combinator; conditions: { field: string; op: string; value?: unknown }[] }[];
}

export type ValueKind = 'list' | 'number' | 'range' | 'period' | 'date' | 'dateRange' | 'month' | 'year' | 'choice' | 'boolean' | 'productList' | 'productListRange' | 'none' | 'customField';

export interface OperatorDef {
  op: string;
  label: string;
  value: ValueKind;
}

export interface FieldDef {
  field: string;
  group: string;
  label: string;
  type: string;
  operators: OperatorDef[];
  options?: { source: string } | { values: { value: string; label: string }[] };
}

export interface FieldCatalogue {
  groups: { key: string; label: string; description: string; fields: FieldDef[] }[];
}

export interface Breakdown {
  total: number;
  eligible: number;
  optedOut: number;
  unverified: number;
  notGiven: number;
  invalidMobile: number;
  suppressed: number;
  duplicateMobiles: number;
}

export interface PreviewResult {
  count: number;
  breakdown: Breakdown;
  sample: { id: string; fullName: string; state: string | null; district: string | null; lastOrderAt: string | null }[];
  updatedAt: string;
}

export interface SegmentRow {
  id: string;
  name: string;
  description: string | null;
  summary: string;
  customers: number | null;
  countedAt: string | null;
  updatedAt: string;
  owner: string | null;
  isSeasonal: boolean;
  lists: number;
}

export interface SegmentDetail {
  id: string;
  name: string;
  description: string | null;
  rules: RulesJson;
  isSeasonal: boolean;
  calendarEntryIds: string[];
  lastCount: number | null;
  lastCountedAt: string | null;
  ownerName: string | null;
  updatedAt: string;
  summary: string;
  description_lines: string[];
  lists: { id: string; name: string; type: 'STATIC' | 'DYNAMIC' }[];
  calendarEntries: { id: string; state: string; crop: string; season: string | null; approvalStatus: string }[];
  unapprovedCalendarEntries: { id: string; state: string; crop: string }[];
}

export interface RuleCustomer {
  id: string;
  code: string;
  fullName: string;
  mobileDisplay: string | null;
  district: string | null;
  state: string | null;
  orderCount: number;
  totalSpend: number;
  lastOrderAt: string | null;
  reason: string;
  eligible: boolean;
}

/** Reason codes from the audience eligibility SQL. */
export const REASON_LABELS: Record<string, string> = {
  ELIGIBLE: 'Eligible',
  INVALID_MOBILE: 'Invalid mobile',
  DUPLICATE: 'Duplicate mobile',
  SUPPRESSED: 'Suppressed',
  OPTED_OUT: 'Opted out',
  UNVERIFIED: 'Consent unverified',
  NOT_GIVEN: 'Consent not given',
};

/** Hand-off from seasonal templates to the builder (sessionStorage). */
export const TEMPLATE_KEY = 'shramik.segmentTemplate';
export interface TemplateHandoff {
  name: string;
  description?: string;
  rules: RulesJson;
  calendarEntryIds?: string[];
  isSeasonal?: boolean;
  unapprovedEntries?: { id: string; state: string; crop: string }[];
}

let seq = 0;
export const newKey = () => `k${Date.now().toString(36)}${(seq++).toString(36)}`;

export function newCondition(): Condition {
  return { key: newKey(), field: '', op: '', value: undefined };
}
export function newGroup(): Group {
  return { key: newKey(), combinator: 'and', conditions: [newCondition()] };
}
export function emptyRules(): Rules {
  return { combinator: 'or', groups: [newGroup()] };
}

export function fromJson(json: RulesJson | null | undefined): Rules {
  if (!json || !Array.isArray(json.groups) || json.groups.length === 0) return emptyRules();
  return {
    combinator: json.combinator === 'and' ? 'and' : 'or',
    groups: json.groups.map((g) => ({
      key: newKey(),
      combinator: g.combinator === 'or' ? 'or' : 'and',
      conditions: (g.conditions ?? []).map((c) => ({ key: newKey(), field: c.field, op: c.op, value: c.value })),
    })),
  };
}

/**
 * Rules to send: conditions without a field are left out (they are shown as "pick a field").
 * `index` maps the server's 0-based [group, condition] back to the editor's keys.
 */
export function toJson(rules: Rules): { json: RulesJson; index: { group: string; conditions: string[] }[]; conditionCount: number } {
  const index: { group: string; conditions: string[] }[] = [];
  const groups: RulesJson['groups'] = [];
  let conditionCount = 0;
  for (const g of rules.groups) {
    const conds = g.conditions.filter((c) => c.field && c.op);
    if (!conds.length) continue;
    index.push({ group: g.key, conditions: conds.map((c) => c.key) });
    groups.push({ combinator: g.combinator, conditions: conds.map((c) => ({ field: c.field, op: c.op, ...(c.value === undefined ? {} : { value: c.value }) })) });
    conditionCount += conds.length;
  }
  return { json: { combinator: rules.combinator, groups }, index, conditionCount };
}

export function countConditions(rules: Rules) {
  return rules.groups.reduce((n, g) => n + g.conditions.length, 0);
}
