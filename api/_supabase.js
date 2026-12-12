// Server helpers that talk to Supabase as the calling user, so the database's
// access rules decide what each request can see. No service key needed.

const url = () => process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = () => process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

const headers = (auth) => ({ apikey: key(), Authorization: auth, 'Content-Type': 'application/json' });

/** Returns the signed-in user, or null. */
export async function getUser(auth) {
  if (!auth || !url()) return null;
  const r = await fetch(`${url()}/auth/v1/user`, { headers: headers(auth) });
  return r.ok ? r.json() : null;
}

export async function select(path, auth) {
  const r = await fetch(`${url()}/rest/v1/${path}`, { headers: headers(auth) });
  if (!r.ok) throw new Error(`Database read failed (${r.status})`);
  return r.json();
}

export async function rpc(name, args, auth) {
  const r = await fetch(`${url()}/rest/v1/rpc/${name}`, { method: 'POST', headers: headers(auth), body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`Database call failed (${r.status})`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

export const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);
