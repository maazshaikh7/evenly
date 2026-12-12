import { useState } from 'react';
import {
  addMember, leaveGroup, logActivity, removeMember, restoreMember, setMe, setMemberAdmin, updateGroup, updateMember,
} from '../lib/api.js';
import { categoryOf } from '../lib/categories.js';
import { CURRENCIES } from '../lib/currency.js';
import { formatMoney } from '../lib/money.js';
import { go, groupLink } from '../lib/router.js';
import { toast } from '../lib/toast.js';
import { Avatar, Money, TopBar } from './ui.jsx';
import { shareGroup } from './GroupPage.jsx';
import { AppOnPhone } from './AppOnPhone.jsx';

function toCSV(group, members, txs) {
  const name = (id) => members.find((m) => m.id === id)?.name || '?';
  const fmt = (map) => Object.entries(map).map(([id, v]) => `${name(id)}: ${Number(v).toFixed(2)}`).join('; ');
  const rows = [['Date', 'Type', 'Description', 'Category', 'Amount', 'Currency', 'Rate', `Amount (${group.currency})`, 'Paid by', 'Split', 'Notes']];
  for (const t of [...txs].reverse()) {
    rows.push([t.date, t.kind, t.description, categoryOf(t.category).label, Number(t.amount).toFixed(2), t.currency,
      t.fx_rate, (t.amount * t.fx_rate).toFixed(2), fmt(t.paid_by), fmt(t.split), t.notes]);
  }
  return rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}

export default function Settings({ group, members, allMembers, txs, me, net, reload, admins = [], amAdmin, upgraded, onDone }) {
  const [name, setName] = useState(group.name);
  const [currency, setCurrency] = useState(group.currency);
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const removed = allMembers.filter((m) => m.archived);
  const meName = allMembers.find((m) => m.id === me)?.name || 'Someone';
  const canEditGroup = amAdmin || !upgraded;

  const run = async (key, fn) => {
    setBusy(key);
    try { await fn(); await reload(); } catch (e) { toast(e.message, 'error'); } finally { setBusy(null); }
  };

  const saveGroup = () => run('group', async () => {
    await updateGroup(group.id, { name: name.trim() || group.name, currency });
    toast('Group updated');
  });

  const add = () => {
    const n = newName.trim();
    if (!n) return;
    run('add', async () => {
      await addMember(group.id, n);
      await logActivity(group.id, me, 'member_added', `added ${n} to the group`);
      setNewName('');
    });
  };

  const saveMember = () => run('edit', async () => {
    await updateMember(editing.id, { name: editing.name.trim() || 'Friend', pay_link: editing.pay_link.trim() });
    setEditing(null);
  });

  const toggleAdmin = (m, makeAdmin) => run(`admin-${m.id}`, async () => {
    await setMemberAdmin(m.id, makeAdmin);
    await logActivity(group.id, me, 'admin', `${makeAdmin ? 'made' : 'removed'} ${m.name} ${makeAdmin ? 'an admin' : 'as admin'}`);
    toast(makeAdmin ? `${m.name} is now an admin` : `${m.name} is no longer an admin`);
  });

  const remove = (m) => {
    if (!window.confirm(`Remove ${m.name} from the group? Their past expenses stay, and you can add them back later.`)) return;
    run(`remove-${m.id}`, async () => {
      await removeMember(m.id);
      await logActivity(group.id, me, 'member_removed', `removed ${m.name} from the group`);
      toast(`${m.name} removed`);
    });
  };

  const restore = (m) => run(`restore-${m.id}`, async () => {
    await restoreMember(m.id);
    await logActivity(group.id, me, 'member_added', `added ${m.name} back to the group`);
  });

  const exportCSV = () => {
    const blob = new Blob([toCSV(group, allMembers, txs)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${group.name.replace(/[^\w-]+/g, '_')}_expenses.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const leave = async () => {
    if (!window.confirm('Remove this group from this phone? You can rejoin any time with the link.')) return;
    await leaveGroup(group.id);
    go('');
  };

  return (
    <div className="page form-page">
      <TopBar left={<button className="text-btn" onClick={onDone}>Done</button>} title="Group settings" />
      <div className="form">
        {!upgraded && (
          <div className="notice warn">
            <strong>Admin tools are off</strong>
            <p className="hint">Run <code>supabase/upgrade-2.sql</code> in Supabase to turn on admins, removing people and personal spending.</p>
          </div>
        )}

        <section className="block">
          <h2>Invite friends</h2>
          <p className="hint">Anyone with this link can join and see this group’s expenses.</p>
          <div className="row">
            <input readOnly value={groupLink(group.id)} onFocus={(e) => e.target.select()} aria-label="Invite link" />
            <button className="btn primary" onClick={() => shareGroup(group)}>Share</button>
          </div>
        </section>

        <section className="block">
          <h2>Group</h2>
          <div className="field"><label htmlFor="sname">Name</label><input id="sname" value={name} onChange={(e) => setName(e.target.value)} disabled={!canEditGroup} /></div>
          <div className="field">
            <label htmlFor="scur">Main currency</label>
            <select id="scur" value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={txs.length > 0 || !canEditGroup}>
              {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </select>
            {txs.length > 0 && <p className="hint">Locked once expenses exist, so past conversions stay correct.</p>}
          </div>
          {canEditGroup
            ? <button className="btn" onClick={saveGroup} disabled={busy === 'group'}>Save group</button>
            : <p className="hint">Only admins can rename the group.</p>}
        </section>

        <section className="block">
          <div className="block-head">
            <h2>People</h2>
            {upgraded && <span className={`badge ${amAdmin ? 'on' : ''}`}>{amAdmin ? 'You’re an admin' : 'Member'}</span>}
          </div>
          <ul className="member-list">
            {members.map((m) => {
              const isAdmin = admins.includes(m.id);
              const bal = net[m.id] || 0;
              const settled = Math.abs(bal) < 0.005;
              return (
                <li key={m.id}>
                  {editing?.id === m.id ? (
                    <div className="member-edit">
                      <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Name" />
                      <input value={editing.pay_link} onChange={(e) => setEditing({ ...editing, pay_link: e.target.value })} placeholder="Payment link, e.g. monzo.me/sam or paypal.me/sam" aria-label="Payment link" />
                      <div className="row"><button className="btn primary" onClick={saveMember}>Save</button><button className="btn" onClick={() => setEditing(null)}>Cancel</button></div>
                      {amAdmin && m.id !== me && (
                        <div className="admin-actions">
                          <button className="btn small" disabled={busy === `admin-${m.id}`} onClick={() => toggleAdmin(m, !isAdmin)}>
                            {isAdmin ? 'Remove as admin' : 'Make admin'}
                          </button>
                          <button className="btn small danger" disabled={!settled || busy === `remove-${m.id}`} onClick={() => remove(m)}>
                            Remove from group
                          </button>
                          {!settled && <p className="hint">They need to settle {formatMoney(Math.abs(bal), group.currency)} before they can be removed.</p>}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <Avatar member={m} size={32} />
                      <span className="who">
                        <span>{m.name}{m.id === me && <span className="muted"> (you)</span>}{isAdmin && <span className="badge on inline">Admin</span>}</span>
                        {m.pay_link && <span className="muted small-line">{m.pay_link}</span>}
                      </span>
                      <Money value={bal} currency={group.currency} signed />
                      <button className="text-btn small" onClick={() => setEditing({ ...m, pay_link: m.pay_link || '' })}>{amAdmin && m.id !== me ? 'Manage' : 'Edit'}</button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="row">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Add a person" maxLength={40}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} aria-label="New person" />
            <button className="btn" onClick={add} disabled={!newName.trim() || busy === 'add'}>Add</button>
          </div>
          {amAdmin && <p className="hint">Tap Manage to make someone admin or remove them. Admins can rename the group, remove people and delete any expense. Admin rights stay on the phone that has them.</p>}

          {removed.length > 0 && (
            <>
              <h3 className="sub-head">Removed</h3>
              <ul className="member-list">
                {removed.map((m) => (
                  <li key={m.id} className="off">
                    <Avatar member={m} size={28} />
                    <span className="who">{m.name}</span>
                    {amAdmin && <button className="text-btn small" disabled={busy === `restore-${m.id}`} onClick={() => restore(m)}>Add back</button>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="block">
          <h2>This phone</h2>
          <AppOnPhone />
          <button className="btn block" onClick={async () => { await setMe(group.id, null); reload(); }}>I’m not {meName}</button>
          <button className="btn block" onClick={exportCSV} disabled={!txs.length}>Export expenses as CSV</button>
          <button className="btn danger block" onClick={leave}>Remove group from this phone</button>
        </section>
      </div>
    </div>
  );
}
