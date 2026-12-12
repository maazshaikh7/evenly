import { useEffect, useMemo, useState } from 'react';
import { deletePersonalExpense, listMyGroups, loadPersonal, savePersonalExpense, savePersonalSettings } from '../lib/api.js';
import { baseMaps } from '../lib/balances.js';
import { CATEGORIES, categoryOf } from '../lib/categories.js';
import { CURRENCIES, fetchRate } from '../lib/currency.js';
import { formatMoney, fromCents, toCents, todayISO } from '../lib/money.js';
import { go } from '../lib/router.js';
import { toast } from '../lib/toast.js';
import { Empty, Sheet, Spinner, TopBar } from './ui.jsx';

const monthKey = (iso) => iso.slice(0, 7);
const shiftMonth = (key, n) => {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const monthName = (key) => new Date(`${key}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export default function Personal() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [month, setMonth] = useState(monthKey(todayISO()));
  const [editing, setEditing] = useState(null); // expense row, or {} for new
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rates, setRates] = useState({});

  const load = async () => {
    try {
      const [p, groups] = await Promise.all([loadPersonal(), listMyGroups()]);
      setData({ ...p, groups });
    } catch (e) {
      setError(/personal_|relation|schema cache/i.test(e.message)
        ? 'Personal spending needs a one-time database update: run supabase/upgrade-2.sql in Supabase.'
        : e.message);
    }
  };
  useEffect(() => { load(); }, []);

  const currency = data?.settings?.currency || data?.groups?.[0]?.currency || 'GBP';
  const budgets = data?.settings?.budgets || {};

  // Rates to convert each group's currency into your personal currency (today's rate, so approximate).
  useEffect(() => {
    if (!data) return;
    const curs = [...new Set(data.groups.map((g) => g.currency))].filter((c) => c !== currency);
    Promise.all(curs.map((c) => fetchRate(c, currency).then((r) => [c, r]).catch(() => [c, null])))
      .then((pairs) => setRates(Object.fromEntries(pairs)));
  }, [data, currency]);

  const entries = useMemo(() => {
    if (!data) return [];
    const own = data.expenses.map((e) => ({
      key: `p-${e.id}`, kind: 'personal', row: e, date: e.date, category: e.category,
      label: e.description || categoryOf(e.category).label,
      value: Number(e.amount) * Number(e.fx_rate || 1),
      detail: e.currency !== currency ? formatMoney(e.amount, e.currency) : null,
    }));
    const shared = [];
    for (const g of data.groups) {
      if (!g.me) continue;
      const rate = g.currency === currency ? 1 : rates[g.currency];
      for (const t of g.txs) {
        if (t.kind !== 'expense') continue;
        const mine = baseMaps(t).owed[g.me] || 0; // your share, in the group currency
        if (mine < 0.005) continue;
        shared.push({
          key: `g-${t.id}`, kind: 'group', group: g, tx: t, date: t.date, category: t.category,
          label: t.description || categoryOf(t.category).label,
          value: rate ? mine * rate : null,
          detail: `${g.emoji} ${g.name} · your share${g.currency !== currency ? ` ${formatMoney(mine, g.currency)}` : ''}`,
        });
      }
    }
    return [...own, ...shared].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [data, rates, currency]);

  if (error) return <div className="center-screen pad"><div className="notice"><h2>Couldn’t open your spending</h2><p>{error}</p><button className="btn" onClick={() => go('')}>Back</button></div></div>;
  if (!data) return <Spinner />;

  const inMonth = entries.filter((e) => monthKey(e.date) === month);
  const sum = (xs) => xs.reduce((s, e) => s + (e.value || 0), 0);
  const total = sum(inMonth);
  const ownTotal = sum(inMonth.filter((e) => e.kind === 'personal'));
  const groupTotal = total - ownTotal;
  const missingRate = inMonth.some((e) => e.value === null);
  const byCat = {};
  for (const e of inMonth) byCat[e.category] = (byCat[e.category] || 0) + (e.value || 0);
  const catRows = CATEGORIES
    .map((c) => ({ ...c, spent: byCat[c.id] || 0, budget: Number(budgets[c.id]) || 0 }))
    .filter((c) => c.spent > 0 || c.budget > 0)
    .sort((a, b) => b.spent - a.spent);
  const totalBudget = Object.values(budgets).reduce((s, v) => s + (Number(v) || 0), 0);
  const isThisMonth = month === monthKey(todayISO());

  return (
    <div className="page personal-page">
      <TopBar
        left={<button className="icon-btn" onClick={() => go('')} aria-label="Back">‹</button>}
        title="My spending"
        right={<button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Budgets and settings">⚙</button>}
      />

      <div className="month-nav">
        <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">‹</button>
        <strong>{monthName(month)}</strong>
        <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, 1))} disabled={isThisMonth} aria-label="Next month">›</button>
      </div>

      <section className="hero">
        <div className="hero-text">
          <p className="hero-label">Spent {isThisMonth ? 'this month' : `in ${monthName(month).split(' ')[0]}`}</p>
          <p className="hero-amount">{formatMoney(total, currency)}</p>
          <p className="hero-sub">{formatMoney(ownTotal, currency)} personal · {formatMoney(groupTotal, currency)} your share in groups</p>
          {totalBudget > 0 && (
            <div className="budget-track hero-track" aria-label={`${Math.round((total / totalBudget) * 100)}% of monthly budget`}>
              <span className={total > totalBudget ? 'over' : ''} style={{ width: `${Math.min(100, (total / totalBudget) * 100)}%` }} />
            </div>
          )}
          {totalBudget > 0 && <p className="hero-sub">{total > totalBudget ? `${formatMoney(total - totalBudget, currency)} over` : `${formatMoney(totalBudget - total, currency)} left`} of {formatMoney(totalBudget, currency)} budget</p>}
        </div>
      </section>

      {catRows.length > 0 && (
        <section className="card">
          <div className="block-head"><h2 className="section-title">By category</h2><button className="text-btn small" onClick={() => setSettingsOpen(true)}>Set budgets</button></div>
          <ul className="hbars">
            {catRows.map((c) => {
              const over = c.budget && c.spent > c.budget;
              return (
                <li key={c.id}>
                  <div className="hbar-head">
                    <span className="hbar-label"><span aria-hidden="true" className="hbar-icon">{c.emoji}</span>{c.label}</span>
                    <span className={`money ${over ? 'neg' : ''}`}>{formatMoney(c.spent, currency)}{c.budget > 0 && <span className="muted"> / {formatMoney(c.budget, currency, { compact: true })}</span>}</span>
                  </div>
                  <div className="budget-track">
                    <span className={over ? 'over' : ''} style={{ width: `${c.budget ? Math.min(100, (c.spent / c.budget) * 100) : Math.min(100, (c.spent / Math.max(1, total)) * 100)}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {inMonth.length === 0 ? (
        <Empty emoji="👛" title="Nothing spent this month">
          <p>Add things you pay for yourself. Your share of group expenses shows up here automatically.</p>
        </Empty>
      ) : (
        <ul className="tx-list">
          {inMonth.map((e) => {
            const cat = categoryOf(e.category);
            return (
              <li key={e.key}>
                <button className="tx" onClick={() => (e.kind === 'personal' ? setEditing(e.row) : go(`g/${e.group.id}/tx/${e.tx.id}`))}>
                  <span className="tx-date">{dayLabel(e.date)}</span>
                  <span className="tx-cat" aria-hidden="true">{cat.emoji}</span>
                  <span className="tx-main">
                    <strong>{e.label}</strong>
                    <span className="muted">{e.kind === 'personal' ? (e.detail ? `Personal · ${e.detail}` : 'Personal') : e.detail}</span>
                  </span>
                  <span className="tx-right">{e.value === null ? '—' : formatMoney(e.value, currency)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {missingRate && <p className="hint center">Some group amounts couldn’t be converted to {currency} right now.</p>}
      <p className="hint center privacy">Only you can see this page. It’s linked to this phone’s sign-in, so it won’t appear on your other devices.</p>

      <button className="fab" onClick={() => setEditing({})}><span aria-hidden="true">＋</span> Add personal expense</button>

      <Sheet open={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? 'Edit expense' : 'Personal expense'}>
        {editing && <PersonalForm row={editing} currency={currency} onDone={() => { setEditing(null); load(); }} />}
      </Sheet>
      <Sheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Budgets and settings">
        {settingsOpen && <PersonalSettings currency={currency} budgets={budgets} entries={entries}
          onDone={() => { setSettingsOpen(false); load(); }} />}
      </Sheet>
    </div>
  );
}

function PersonalForm({ row, currency: home, onDone }) {
  const [amount, setAmount] = useState(row.id ? String(row.amount) : '');
  const [cur, setCur] = useState(row.currency || home);
  const [rate, setRate] = useState(row.fx_rate ? String(Number(row.fx_rate)) : '1');
  const [description, setDescription] = useState(row.description || '');
  const [category, setCategory] = useState(row.category || 'food');
  const [date, setDate] = useState(row.date || todayISO());
  const [notes, setNotes] = useState(row.notes || '');
  const [busy, setBusy] = useState(false);
  const foreign = cur !== home;
  const cents = toCents(amount);
  const rateNum = parseFloat(String(rate).replace(',', '.'));

  const changeCur = async (c) => {
    setCur(c);
    if (c === home) { setRate('1'); return; }
    try { setRate(String(+(await fetchRate(c, home, date)).toFixed(6))); } catch { setRate(''); }
  };

  const save = async (e) => {
    e.preventDefault();
    if (cents <= 0 || (foreign && !(rateNum > 0))) return;
    setBusy(true);
    try {
      await savePersonalExpense({
        ...(row.id ? { id: row.id } : {}),
        description: description.trim() || categoryOf(category).label,
        category, amount: fromCents(cents), currency: cur, fx_rate: foreign ? rateNum : 1, date, notes: notes.trim(),
      });
      toast(row.id ? 'Updated' : 'Added');
      onDone();
    } catch (err) { toast(err.message, 'error'); setBusy(false); }
  };

  const remove = async () => {
    if (!window.confirm('Delete this expense?')) return;
    setBusy(true);
    try { await deletePersonalExpense(row.id); onDone(); } catch (err) { toast(err.message, 'error'); setBusy(false); }
  };

  return (
    <form className="form" onSubmit={save}>
      <div className="amount-row">
        <select className="cur-select" value={cur} onChange={(e) => changeCur(e.target.value)} aria-label="Currency">
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </select>
        <input className="amount-input" inputMode="decimal" placeholder="0.00" value={amount} autoFocus={!row.id}
          onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} aria-label="Amount" />
      </div>
      {foreign && (
        <div className="fx">
          <label htmlFor="prate">1 {cur} =</label>
          <input id="prate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          <span>{home}</span>
        </div>
      )}
      <div className="field"><label htmlFor="pdesc">What was it?</label>
        <input id="pdesc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Coffee, gym, phone bill" maxLength={120} /></div>
      <div className="field">
        <span className="label">Category</span>
        <div className="cat-grid">
          {CATEGORIES.map((c) => (
            <button type="button" key={c.id} className={`cat ${category === c.id ? 'on' : ''}`} onClick={() => setCategory(c.id)} aria-pressed={category === c.id}>
              <span aria-hidden="true">{c.emoji}</span>{c.label}
            </button>
          ))}
        </div>
      </div>
      <div className="field"><label htmlFor="pdate">Date</label>
        <input id="pdate" type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} /></div>
      <div className="field"><label htmlFor="pnotes">Notes</label>
        <textarea id="pnotes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></div>
      <button className="btn primary big block" disabled={busy || cents <= 0}>{busy ? 'Saving…' : row.id ? 'Save changes' : 'Add expense'}</button>
      {row.id && <button type="button" className="btn danger block" onClick={remove} disabled={busy}>Delete</button>}
    </form>
  );
}

function PersonalSettings({ currency, budgets, entries, onDone }) {
  const [cur, setCur] = useState(currency);
  const [vals, setVals] = useState(Object.fromEntries(CATEGORIES.map((c) => [c.id, budgets[c.id] ? String(budgets[c.id]) : ''])));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const clean = Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, fromCents(toCents(v))]).filter(([, v]) => v > 0));
      await savePersonalSettings({ currency: cur, budgets: clean });
      toast('Saved');
      onDone();
    } catch (e) { toast(e.message, 'error'); setBusy(false); }
  };

  const exportCSV = () => {
    const rows = [['Date', 'Description', 'Category', 'Source', `Amount (${currency})`]];
    for (const e of entries) rows.push([e.date, e.label, categoryOf(e.category).label, e.kind === 'personal' ? 'Personal' : e.group.name, e.value === null ? '' : e.value.toFixed(2)]);
    const blob = new Blob([rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'my_spending.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="form">
      <div className="field">
        <label htmlFor="pcur">My currency</label>
        <select id="pcur" value={cur} onChange={(e) => setCur(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
        <p className="hint">Totals and budgets are shown in this currency. Group shares are converted at today’s rate.</p>
      </div>
      <div className="field">
        <span className="label">Monthly budgets</span>
        <ul className="split-list">
          {CATEGORIES.map((c) => (
            <li key={c.id}>
              <span aria-hidden="true">{c.emoji}</span><span className="who">{c.label}</span>
              <input className="num" inputMode="decimal" placeholder="No limit" value={vals[c.id]} aria-label={`${c.label} budget`}
                onChange={(e) => setVals({ ...vals, [c.id]: e.target.value.replace(/[^\d.,]/g, '') })} />
            </li>
          ))}
        </ul>
      </div>
      <button className="btn primary big block" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      <button className="btn block" onClick={exportCSV} disabled={!entries.length}>Export all spending (CSV)</button>
    </div>
  );
}
