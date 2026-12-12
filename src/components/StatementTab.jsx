import { useMemo } from 'react';
import { statement } from '../lib/balances.js';
import { categoryOf } from '../lib/categories.js';
import { formatMoney } from '../lib/money.js';
import { go } from '../lib/router.js';
import { Avatar, Empty } from './ui.jsx';

const monthLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const tone = (v) => (v > 0.004 ? 'pos' : v < -0.004 ? 'neg' : 'muted');
const bal = (v, cur) => (Math.abs(v) < 0.005 ? 'square' : formatMoney(v, cur, { signed: true }));

function toCSV(rows, cur, name) {
  const head = ['Date', 'Description', 'Type', `Paid (${cur})`, `Share (${cur})`, `Change (${cur})`, `Balance before (${cur})`, `Balance after (${cur})`];
  const lines = rows.map((r) => [r.tx.date, r.label, r.tx.kind, r.paid.toFixed(2), r.owed.toFixed(2), r.change.toFixed(2), r.before.toFixed(2), r.after.toFixed(2)]);
  return [[`Statement for ${name}`], head, ...lines].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
}

export default function StatementTab({ group, members, allMembers, txs, me, who, onWho }) {
  const cur = group.currency;
  const byId = Object.fromEntries(allMembers.map((m) => [m.id, m]));
  const name = (id) => (id === me ? 'you' : byId[id]?.name || 'someone');
  const person = byId[who] || byId[me];
  // Removed people still have a history worth reading.
  const pickable = [...members, ...allMembers.filter((m) => m.archived && txs.some((t) => t.paid_by[m.id] || t.split[m.id]))];

  const rows = useMemo(() => statement(txs, person?.id).map((r) => {
    const t = r.tx;
    let label;
    if (t.kind === 'payment') {
      const from = Object.keys(t.paid_by)[0], to = Object.keys(t.split)[0];
      label = from === person.id ? `Paid ${name(to)}` : `Received from ${name(from)}`;
    } else label = t.description || categoryOf(t.category).label;
    return { ...r, label };
  }), [txs, person?.id, allMembers]); // eslint-disable-line

  const months = useMemo(() => {
    const out = [];
    for (const r of [...rows].reverse()) {
      const key = r.tx.date.slice(0, 7);
      if (!out.length || out.at(-1).key !== key) out.push({ key, label: monthLabel(r.tx.date), items: [] });
      out.at(-1).items.push(r);
    }
    return out;
  }, [rows]);

  const totals = rows.reduce((s, r) => {
    if (r.tx.kind === 'payment') { s.sent += r.paid; s.received += r.owed; }
    else { s.paid += r.paid; s.share += r.owed; }
    return s;
  }, { paid: 0, share: 0, sent: 0, received: 0 });
  const closing = rows.at(-1)?.after || 0;
  const isMe = person?.id === me;

  const exportCSV = () => {
    const blob = new Blob([toCSV(rows, cur, person.name)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${group.name}_${person.name}_statement.csv`.replace(/[^\w.-]+/g, '_');
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div>
      <div className="chip-row scroll-row" role="tablist" aria-label="Whose statement">
        {pickable.map((m) => (
          <button key={m.id} type="button" role="tab" aria-selected={m.id === person?.id}
            className={`person-chip ${m.id === person?.id ? 'on' : ''}`} onClick={() => onWho(m.id)}>
            <Avatar member={m} size={24} />{m.id === me ? 'You' : m.name}{m.archived && <span className="muted"> (removed)</span>}
          </button>
        ))}
      </div>

      <section className="card statement-summary">
        <div className="stmt-close">
          <span className="muted">{isMe ? 'Your balance now' : `${person?.name}’s balance now`}</span>
          <strong className={tone(closing)}>{bal(closing, cur)}</strong>
          <span className="muted small-line">{closing > 0.004 ? (isMe ? 'you’re owed this' : 'is owed this') : closing < -0.004 ? (isMe ? 'you owe this' : 'owes this') : 'nothing owed either way'}</span>
        </div>
        <dl className="stmt-totals">
          <div><dt>Paid for the group</dt><dd>{formatMoney(totals.paid, cur)}</dd></div>
          <div><dt>{isMe ? 'Your share' : 'Their share'}</dt><dd>{formatMoney(totals.share, cur)}</dd></div>
          <div><dt>Payments sent</dt><dd>{formatMoney(totals.sent, cur)}</dd></div>
          <div><dt>Payments received</dt><dd>{formatMoney(totals.received, cur)}</dd></div>
        </dl>
      </section>

      {rows.length === 0 ? (
        <Empty emoji="📄" title="Nothing on this statement yet">
          <p>{isMe ? 'Expenses and payments you’re part of' : `Expenses and payments ${person?.name} is part of`} will appear here with the balance before and after each one.</p>
        </Empty>
      ) : (
        <>
          {months.map((m) => (
            <section key={m.key} className="month">
              <h2 className="month-label">{m.label}</h2>
              <ul className="tx-list stmt-list">
                {m.items.map((r) => (
                  <li key={r.tx.id}>
                    <button className="stmt-row" onClick={() => go(`g/${group.id}/tx/${r.tx.id}`)}>
                      <span className="tx-date">{dayLabel(r.tx.date)}</span>
                      <span className="tx-main">
                        <strong>{r.label}</strong>
                        <span className="muted">
                          {r.tx.kind === 'payment'
                            ? 'Payment'
                            : [r.paid > 0.004 && `paid ${formatMoney(r.paid, cur)}`, `share ${formatMoney(r.owed, cur)}`].filter(Boolean).join(' · ')}
                        </span>
                        <span className="stmt-flow">
                          <span className={tone(r.before)}>{bal(r.before, cur)}</span>
                          <span aria-hidden="true">→</span>
                          <span className={tone(r.after)}><b>{bal(r.after, cur)}</b></span>
                        </span>
                      </span>
                      <span className={`tx-right ${tone(r.change)}`}>
                        <small>change</small>{formatMoney(r.change, cur, { signed: true })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="hint">Balance before → after each item. Plus means {isMe ? 'you’re' : 'they’re'} owed money, minus means {isMe ? 'you owe' : 'they owe'}.</p>
          <button className="btn block" onClick={exportCSV}>Download this statement (CSV)</button>
        </>
      )}
    </div>
  );
}
