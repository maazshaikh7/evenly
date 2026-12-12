// Turns the assistant's proposed expense into the same state the expense form uses,
// then checks it with the app's own split maths, so amounts are exact to the penny.
import { CATEGORIES } from './categories.js';
import { CURRENCIES } from './currency.js';
import { fromCents, todayISO, toCents, uid } from './money.js';
import { computePayers, computeSplit, itemizedTotalCents } from './splits.js';

const clean = (s) => String(s || '').trim().toLowerCase();

/** Resolves "id", "new:Name" or a plain name to a member id (or a "new:Name" placeholder). */
function resolver(members) {
  const byId = new Set(members.map((m) => m.id));
  return (ref) => {
    if (!ref) return null;
    if (byId.has(ref)) return ref;
    const name = String(ref).replace(/^new:/i, '').trim();
    const hit = members.find((m) => clean(m.name) === clean(name));
    if (hit) return hit.id;
    return name ? `new:${name.slice(0, 40)}` : null;
  };
}

export function proposalToDraft(exp, members, me, groupCurrency) {
  const ref = resolver(members);
  const newPeople = new Set();
  const r = (x) => { const id = ref(x); if (id?.startsWith('new:')) newPeople.add(id); return id; };

  const mode = ['equal', 'exact', 'percent', 'shares', 'itemized'].includes(exp.split_mode) ? exp.split_mode : 'equal';
  const parts = (exp.participants || []).map((p) => ({ id: r(p.member), value: p.value })).filter((p) => p.id);
  const items = mode === 'itemized'
    ? (exp.items || []).map((it) => ({ id: uid(), name: String(it.name || ''), price: String(it.price ?? ''), people: (it.people || []).map(r).filter(Boolean) }))
    : [];
  const payers = (exp.paid_by || []).map((p) => ({ id: r(p.member), amount: p.amount })).filter((p) => p.id);

  const allIds = [...members.map((m) => m.id), ...newPeople];
  const values = { exact: {}, percent: {}, shares: Object.fromEntries(allIds.map((id) => [id, 0])) };
  for (const p of parts) {
    if (mode === 'exact') values.exact[p.id] = String(p.value ?? '');
    if (mode === 'percent') values.percent[p.id] = String(p.value ?? '');
    if (mode === 'shares') values.shares[p.id] = Number(p.value) || 0;
  }

  const draft = {
    description: String(exp.description || '').slice(0, 120),
    amount: String(exp.amount ?? ''),
    currency: CURRENCIES.includes(String(exp.currency).toUpperCase()) ? String(exp.currency).toUpperCase() : groupCurrency,
    date: /^\d{4}-\d{2}-\d{2}$/.test(exp.date) && exp.date <= todayISO() ? exp.date : todayISO(),
    category: CATEGORIES.some((c) => c.id === exp.category) ? exp.category : 'other',
    notes: '',
    mode,
    included: mode === 'equal' ? (parts.length ? parts.map((p) => p.id) : allIds) : allIds,
    values,
    items,
    tax: exp.tax ? String(exp.tax) : '',
    tip: exp.tip ? String(exp.tip) : '',
    payMode: payers.length > 1 ? 'multi' : 'single',
    payer: payers[0]?.id || me,
    payValues: payers.length > 1 ? Object.fromEntries(payers.map((p) => [p.id, String(p.amount)])) : {},
    explanation: String(exp.explanation || ''),
    newPeople: [...newPeople],
  };
  return draft;
}

/** Runs the app's split maths on a draft. */
export function checkDraft(draft, ids) {
  const meta = { mode: draft.mode, included: draft.included, values: draft.values, items: draft.items, tax: draft.tax, tip: draft.tip };
  const totalCents = draft.mode === 'itemized' ? itemizedTotalCents(meta) : toCents(draft.amount);
  const split = computeSplit(meta, totalCents, ids);
  const pay = computePayers(draft, totalCents, ids);
  const error = totalCents <= 0 ? 'The total needs to be above zero.' : !split.ok ? split.error : !pay.ok ? pay.error : null;
  return { totalCents, split, pay, error };
}

/** Replaces "new:Name" placeholders with real member ids everywhere in a draft. */
export function remapDraft(draft, map) {
  const m = (id) => map[id] || id;
  const keys = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [m(k), v]));
  return {
    ...draft,
    included: draft.included.map(m),
    values: { exact: keys(draft.values.exact), percent: keys(draft.values.percent), shares: keys(draft.values.shares) },
    items: draft.items.map((it) => ({ ...it, people: it.people.map(m) })),
    payer: m(draft.payer),
    payValues: keys(draft.payValues),
    newPeople: [],
  };
}

/** The database row for a checked draft. */
export function draftToRow(draft, check, { group, me, rate }) {
  const amounts = (c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, fromCents(v)]));
  const cat = CATEGORIES.find((c) => c.id === draft.category);
  const { mode, included, values, items, tax, tip, payMode, payer, payValues } = draft;
  return {
    group_id: group.id,
    created_by: me,
    kind: 'expense',
    description: draft.description.trim() || cat.label,
    category: draft.category,
    amount: fromCents(check.totalCents),
    currency: draft.currency,
    fx_rate: draft.currency === group.currency ? 1 : rate,
    date: draft.date,
    paid_by: amounts(check.pay.cents),
    split: amounts(check.split.cents),
    split_meta: { mode, included, values, items, tax, tip, payMode, payer, payValues },
    notes: draft.notes || '',
  };
}
