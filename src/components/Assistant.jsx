import { useEffect, useRef, useState } from 'react';
import { addMember, logActivity, saveTx } from '../lib/api.js';
import { categoryOf } from '../lib/categories.js';
import { fetchRate } from '../lib/currency.js';
import { setDraft } from '../lib/draft.js';
import { imageToBase64 } from '../lib/image.js';
import { formatMoney, fromCents, todayISO, uid } from '../lib/money.js';
import { checkDraft, draftToRow, proposalToDraft, remapDraft } from '../lib/proposal.js';
import { go } from '../lib/router.js';
import { accessToken } from '../lib/supabase.js';
import { toast } from '../lib/toast.js';
import { Avatar, TopBar } from './ui.jsx';

const EXAMPLES = [
  'I paid 60 for dinner, split with everyone',
  'Sara paid 45 for the taxi, just her, me and Ali',
  'Groceries 82.40, I paid, Ali pays double',
];

export default function Assistant({ group, members, me, onDone }) {
  const [msgs, setMsgs] = useState([{
    id: 'hi', role: 'assistant',
    text: 'Tell me what was paid and who it’s for, or send a photo of the bill. I’ll work out the split and show it to you before anything is saved.',
  }]);
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState(null); // { file, url }
  const [sending, setSending] = useState(false);
  const fileRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, sending]);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  const send = async (e) => {
    e?.preventDefault();
    const message = text.trim();
    if ((!message && !photo) || sending) return;
    const userMsg = { id: uid(), role: 'user', text: message, imageUrl: photo ? URL.createObjectURL(photo.file) : null };
    const history = msgs.filter((m) => m.id !== 'hi').map((m) => ({ role: m.role, text: m.text || (m.imageUrl ? '(sent a bill photo)' : ''), expense: m.expense || null }));
    setMsgs((xs) => [...xs, userMsg]);
    setText('');
    const sentPhoto = photo;
    setPhoto(null);
    setSending(true);
    try {
      const image = sentPhoto ? await imageToBase64(sentPhoto.file) : undefined;
      const token = await accessToken();
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ groupId: group.id, me, today: todayISO(), history, message, image }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'The assistant isn’t set up on this server yet.');
      setMsgs((xs) => [...xs, { id: uid(), role: 'assistant', text: data.reply, expense: data.expense }]);
    } catch (err) {
      setMsgs((xs) => [...xs, { id: uid(), role: 'assistant', text: err.message, error: true }]);
    } finally {
      setSending(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const markSaved = (id) => setMsgs((xs) => xs.map((m) => (m.id === id ? { ...m, saved: true } : m)));

  return (
    <div className="page assistant-page">
      <TopBar left={<button className="text-btn" onClick={onDone}>Back</button>} title={<span>✨ Assistant</span>} />

      <ul className="chat" aria-live="polite">
        {msgs.map((m) => (
          <li key={m.id} className={`bubble-row ${m.role}`}>
            <div className={`bubble ${m.role} ${m.error ? 'error' : ''}`}>
              {m.imageUrl && <img src={m.imageUrl} alt="Bill you sent" className="bubble-img" />}
              {m.text && <p>{m.text}</p>}
            </div>
            {m.expense && (
              <Proposal expense={m.expense} group={group} members={members} me={me} saved={m.saved} onSaved={() => markSaved(m.id)} />
            )}
          </li>
        ))}
        {sending && <li className="bubble-row assistant"><div className="bubble assistant typing"><span /><span /><span /></div></li>}
        <li ref={endRef} />
      </ul>

      {msgs.length === 1 && (
        <div className="chip-row examples">
          {EXAMPLES.map((x) => <button key={x} type="button" className="name-chip" onClick={() => setText(x)}>{x}</button>)}
        </div>
      )}

      <form className="composer" onSubmit={send}>
        {photo && (
          <div className="attach-preview">
            <img src={photo.url} alt="Bill to send" />
            <button type="button" className="icon-btn" onClick={() => setPhoto(null)} aria-label="Remove photo">✕</button>
          </div>
        )}
        <div className="composer-row">
          <button type="button" className="icon-btn" onClick={() => fileRef.current?.click()} aria-label="Attach a bill photo" disabled={sending}>📷</button>
          <input ref={fileRef} type="file" accept="image/*" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) setPhoto({ file: f, url: URL.createObjectURL(f) }); }} />
          <textarea rows={1} value={text} placeholder={photo ? 'Add a note (optional), e.g. “I had the pasta”' : 'e.g. I paid 60 for dinner with Ali and Sara'}
            onChange={(e) => setText(e.target.value)} aria-label="Message"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <button className="btn primary" disabled={sending || (!text.trim() && !photo)}>Send</button>
        </div>
      </form>
    </div>
  );
}

function Proposal({ expense, group, members, me, saved, onSaved }) {
  const [busy, setBusy] = useState(false);
  const draft = proposalToDraft(expense, members, me, group.currency);
  const ids = [...members.map((m) => m.id), ...draft.newPeople];
  const check = checkDraft(draft, ids);
  const nameOf = (id) => (id === me ? 'You' : id.startsWith('new:') ? `${id.slice(4)} (new)` : members.find((m) => m.id === id)?.name || 'Someone');
  const memberOf = (id) => members.find((m) => m.id === id) || { id, name: id.replace(/^new:/, '') };
  const cur = draft.currency;
  const cat = categoryOf(draft.category);

  // Adds anyone new to the group, then returns the draft with real ids.
  const materialise = async () => {
    const map = {}, created = [];
    for (const ref of draft.newPeople) {
      const m = await addMember(group.id, ref.slice(4));
      await logActivity(group.id, me, 'member_added', `added ${m.name} to the group`);
      map[ref] = m.id; created.push(m);
    }
    return { d: remapDraft(draft, map), created };
  };

  const rateFor = async (d) => (d.currency === group.currency ? 1 : fetchRate(d.currency, group.currency, d.date));

  const accept = async () => {
    setBusy(true);
    try {
      const { d, created } = await materialise();
      const allIds = [...members.map((m) => m.id), ...created.map((m) => m.id)];
      const c = checkDraft(d, allIds);
      if (c.error) throw new Error(c.error);
      let rate;
      try { rate = await rateFor(d); } catch { throw new Error('Couldn’t get the exchange rate. Tap “Edit first” to type it in.'); }
      const row = draftToRow(d, c, { group, me, rate });
      await saveTx(row);
      const summary = `added “${row.description}” (${formatMoney(row.amount, row.currency)})`;
      await logActivity(group.id, me, 'added', summary);
      toast('Expense added');
      onSaved();
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };

  const edit = async () => {
    setBusy(true);
    try {
      const { d, created } = await materialise();
      let rate = null;
      try { rate = await rateFor(d); } catch { /* the form will fetch or ask */ }
      setDraft(group.id, { ...d, extraPeople: created, rate: d.currency === group.currency ? null : rate });
      go(`g/${group.id}/add`);
    } catch (e) { toast(e.message, 'error'); setBusy(false); }
  };

  const total = fromCents(check.totalCents);
  const payers = Object.entries(check.pay.cents || {});
  const shares = Object.entries(check.split.cents || {}).filter(([, v]) => v);

  return (
    <div className={`proposal ${saved ? 'saved' : ''}`}>
      <div className="proposal-head">
        <span className="tx-cat" aria-hidden="true">{cat.emoji}</span>
        <div>
          <strong>{draft.description || cat.label}</strong>
          <span className="muted">{cat.label} · {new Date(`${draft.date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
        </div>
        <span className="money proposal-total">{formatMoney(total, cur)}</span>
      </div>

      {payers.length > 0 && (
        <p className="proposal-paid">
          Paid by {payers.map(([id, v], i) => (
            <span key={id}>{i > 0 && (i === payers.length - 1 ? ' and ' : ', ')}<strong>{nameOf(id)}</strong>{payers.length > 1 && ` (${formatMoney(fromCents(v), cur)})`}</span>
          ))}
        </p>
      )}

      {shares.length > 0 && (
        <ul className="split-list summary">
          {shares.map(([id, v]) => (
            <li key={id}>
              <Avatar member={memberOf(id)} size={24} />
              <span className="who">{nameOf(id)}</span>
              <span className="share">{formatMoney(fromCents(v), cur)}</span>
            </li>
          ))}
        </ul>
      )}

      {draft.explanation && <p className="proposal-why">{draft.explanation}</p>}
      {draft.newPeople.length > 0 && <p className="hint">Saving adds {draft.newPeople.map((x) => x.slice(4)).join(', ')} to the group.</p>}
      {cur !== group.currency && <p className="hint">Converted to {group.currency} at the rate for that day when saved.</p>}
      {check.error && <p className="inline-error">{check.error} Tap “Edit first” to fix it.</p>}

      {saved ? (
        <p className="proposal-done">✓ Added to the group</p>
      ) : (
        <div className="row proposal-actions">
          <button className="btn primary" onClick={accept} disabled={busy || Boolean(check.error)}>{busy ? 'Saving…' : 'Add it'}</button>
          <button className="btn" onClick={edit} disabled={busy}>Edit first</button>
        </div>
      )}
    </div>
  );
}
