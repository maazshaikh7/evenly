import { supabase, currentUserId } from './supabase.js';

const check = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};

export async function listMyGroups() {
  const uid = await currentUserId();
  const rows = check(
    await supabase.from('group_devices').select('group_id, member_id, groups(*)').eq('user_id', uid)
  );
  const groups = rows.filter((r) => r.groups);
  if (!groups.length) return [];
  const txs = check(
    await supabase.from('transactions').select('id, group_id, kind, description, category, amount, currency, paid_by, split, fx_rate, date, created_at')
      .in('group_id', groups.map((g) => g.group_id))
  );
  return groups
    .map((r) => ({ ...r.groups, me: r.member_id, txs: txs.filter((t) => t.group_id === r.group_id) }))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

export async function createGroup({ name, emoji, currency, members, meIndex }) {
  return check(await supabase.rpc('create_group', {
    p_name: name, p_emoji: emoji, p_currency: currency, p_members: members, p_me: meIndex + 1,
  }));
}

export const joinGroup = async (id) => check(await supabase.rpc('join_group', { gid: id }));

export async function loadGroup(id) {
  const uid = await currentUserId();
  const [group, members, txs, device] = await Promise.all([
    supabase.from('groups').select('*').eq('id', id).single().then(check),
    supabase.from('members').select('*').eq('group_id', id).order('created_at').then(check),
    supabase.from('transactions').select('*').eq('group_id', id)
      .order('date', { ascending: false }).order('created_at', { ascending: false }).then(check),
    supabase.from('group_devices').select('member_id').eq('group_id', id).eq('user_id', uid).maybeSingle().then(check),
  ]);
  // Admin info needs supabase/upgrade-2.sql. Without it the app still works, minus admin tools.
  let admins = [], amAdmin = false, upgraded = true;
  try {
    const [a, b] = await Promise.all([
      supabase.rpc('group_admin_members', { gid: id }).then(check),
      supabase.rpc('is_group_admin', { gid: id }).then(check),
    ]);
    admins = a || []; amAdmin = Boolean(b);
  } catch { upgraded = false; }
  return { group, members, txs, me: device?.member_id || null, admins, amAdmin, upgraded };
}

export async function setMe(groupId, memberId) {
  const uid = await currentUserId();
  check(await supabase.from('group_devices').update({ member_id: memberId }).eq('group_id', groupId).eq('user_id', uid));
}

export async function leaveGroup(groupId) {
  const uid = await currentUserId();
  check(await supabase.from('group_devices').delete().eq('group_id', groupId).eq('user_id', uid));
}

export const addMember = async (groupId, name) =>
  check(await supabase.from('members').insert({ group_id: groupId, name }).select().single());

export const updateMember = async (id, patch) =>
  check(await supabase.from('members').update(patch).eq('id', id));

export const updateGroup = async (id, patch) =>
  check(await supabase.from('groups').update(patch).eq('id', id));

export async function saveTx(tx) {
  const row = { ...tx, updated_at: new Date().toISOString() };
  if (tx.id) return check(await supabase.from('transactions').update(row).eq('id', tx.id).select().single());
  return check(await supabase.from('transactions').insert(row).select().single());
}

export const deleteTx = async (id) => check(await supabase.from('transactions').delete().eq('id', id));

export async function logActivity(groupId, memberId, action, summary) {
  // Activity is a nice-to-have; never block the main action on it.
  await supabase.from('activity').insert({ group_id: groupId, member_id: memberId, action, summary });
}

export const loadActivity = async (groupId) =>
  check(await supabase.from('activity').select('*').eq('group_id', groupId)
    .order('created_at', { ascending: false }).limit(200));

export function subscribeGroup(groupId, onChange) {
  let t;
  const fire = () => { clearTimeout(t); t = setTimeout(onChange, 250); };
  const ch = supabase.channel(`group-${groupId}`);
  ['transactions', 'members', 'activity'].forEach((table) =>
    ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: `group_id=eq.${groupId}` }, fire)
  );
  ch.subscribe();
  return () => { clearTimeout(t); supabase.removeChannel(ch); };
}

// ── Admin ──
export const setMemberAdmin = async (memberId, admin) =>
  check(await supabase.rpc('set_member_admin', { p_member: memberId, p_admin: admin }));
export const removeMember = async (memberId) => check(await supabase.rpc('remove_member', { p_member: memberId }));
export const restoreMember = async (memberId) => check(await supabase.rpc('restore_member', { p_member: memberId }));

// ── Personal spending (private to this sign-in) ──
export async function loadPersonal() {
  const uid = await currentUserId();
  const [settings, expenses] = await Promise.all([
    supabase.from('personal_settings').select('*').eq('user_id', uid).maybeSingle().then(check),
    supabase.from('personal_expenses').select('*').eq('user_id', uid)
      .order('date', { ascending: false }).order('created_at', { ascending: false }).then(check),
  ]);
  return { settings, expenses };
}
export async function savePersonalSettings(patch) {
  const uid = await currentUserId();
  return check(await supabase.from('personal_settings')
    .upsert({ user_id: uid, ...patch, updated_at: new Date().toISOString() }).select().single());
}
export async function savePersonalExpense(row) {
  if (row.id) return check(await supabase.from('personal_expenses').update(row).eq('id', row.id).select().single());
  return check(await supabase.from('personal_expenses').insert(row).select().single());
}
export const deletePersonalExpense = async (id) => check(await supabase.from('personal_expenses').delete().eq('id', id));
