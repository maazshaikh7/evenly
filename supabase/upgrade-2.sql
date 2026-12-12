-- Evenly upgrade 2: admins, removing people, personal spending, push notifications.
-- Run once in Supabase → SQL Editor → New query → paste → Run, after schema.sql.
-- Safe to run again.

-- ───────────── Admins ─────────────
-- Admin rights belong to a phone (its anonymous sign-in), not to a name,
-- so nobody can become admin just by tapping the admin's name on the "Which one is you?" screen.

alter table public.members add column if not exists archived boolean not null default false;

create table if not exists public.group_admins (
  group_id  uuid not null references public.groups(id) on delete cascade,
  user_id   uuid not null,
  added_at  timestamptz not null default now(),
  primary key (group_id, user_id)
);
alter table public.group_admins enable row level security;
-- No policies on purpose: read and changed only through the functions below.

-- Existing groups: whoever created them becomes admin.
insert into public.group_admins (group_id, user_id)
  select id, created_by from public.groups where created_by is not null
  on conflict do nothing;

create or replace function public.is_group_admin(gid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (select 1 from group_admins where group_id = gid and user_id = auth.uid());
$$;

-- Members whose phone is an admin, for showing the "Admin" badge.
create or replace function public.group_admin_members(gid uuid)
returns setof uuid language sql security definer stable set search_path = public as $$
  select distinct d.member_id
  from group_devices d
  join group_admins a on a.group_id = d.group_id and a.user_id = d.user_id
  where d.group_id = gid and d.member_id is not null and public.is_group_member(gid);
$$;

-- Net balance of one person in their group's currency (positive = is owed).
create or replace function public.member_balance(p_member uuid)
returns numeric language sql stable set search_path = public as $$
  select coalesce(sum(
    (coalesce((t.paid_by ->> p_member::text)::numeric, 0) - coalesce((t.split ->> p_member::text)::numeric, 0)) * t.fx_rate
  ), 0)
  from transactions t
  where t.group_id = (select group_id from members where id = p_member);
$$;

create or replace function public.set_member_admin(p_member uuid, p_admin boolean)
returns void language plpgsql security definer set search_path = public as $$
declare gid uuid;
begin
  select group_id into gid from members where id = p_member;
  if gid is null then raise exception 'Person not found'; end if;
  if not is_group_admin(gid) then raise exception 'Only admins can change who is admin'; end if;
  if p_admin then
    if not exists (select 1 from group_devices where group_id = gid and member_id = p_member) then
      raise exception 'They need to open the group link on their own phone first';
    end if;
    insert into group_admins (group_id, user_id)
      select gid, user_id from group_devices where group_id = gid and member_id = p_member
      on conflict do nothing;
  else
    delete from group_admins a using group_devices d
      where a.group_id = gid and d.group_id = gid and d.user_id = a.user_id and d.member_id = p_member;
    if not exists (select 1 from group_admins where group_id = gid) then
      raise exception 'A group needs at least one admin';
    end if;
  end if;
end $$;

create or replace function public.remove_member(p_member uuid)
returns void language plpgsql security definer set search_path = public as $$
declare gid uuid; bal numeric;
begin
  select group_id into gid from members where id = p_member;
  if gid is null then raise exception 'Person not found'; end if;
  if not is_group_admin(gid) then raise exception 'Only admins can remove people'; end if;
  bal := member_balance(p_member);
  if abs(bal) >= 0.005 then
    raise exception 'Settle their balance first (%)', round(bal, 2);
  end if;
  delete from group_admins a using group_devices d
    where a.group_id = gid and d.group_id = gid and d.user_id = a.user_id and d.member_id = p_member;
  if not exists (select 1 from group_admins where group_id = gid) then
    raise exception 'A group needs at least one admin. Make someone else admin first';
  end if;
  update members set archived = true where id = p_member;
  -- Their phone goes back to "Which one is you?" and can't pick this name again.
  update group_devices set member_id = null where group_id = gid and member_id = p_member;
end $$;

create or replace function public.restore_member(p_member uuid)
returns void language plpgsql security definer set search_path = public as $$
declare gid uuid;
begin
  select group_id into gid from members where id = p_member;
  if gid is null then raise exception 'Person not found'; end if;
  if not is_group_admin(gid) then raise exception 'Only admins can add people back'; end if;
  update members set archived = false where id = p_member;
end $$;

-- New groups: the creator is admin.
create or replace function public.create_group(
  p_name text, p_emoji text, p_currency text, p_members text[], p_me int
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  gid uuid; mid uuid; me_id uuid; i int;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  insert into groups (name, emoji, currency, created_by)
    values (p_name, coalesce(nullif(p_emoji, ''), '💸'), p_currency, auth.uid())
    returning id into gid;
  for i in 1 .. coalesce(array_length(p_members, 1), 0) loop
    insert into members (group_id, name) values (gid, p_members[i]) returning id into mid;
    if i = p_me then me_id := mid; end if;
  end loop;
  insert into group_devices (group_id, user_id, member_id) values (gid, auth.uid(), me_id);
  insert into group_admins (group_id, user_id) values (gid, auth.uid());
  insert into activity (group_id, member_id, action, summary) values (gid, me_id, 'created', 'created the group');
  return gid;
end $$;

-- Only admins rename the group or change its currency.
drop policy if exists "groups_update" on public.groups;
create policy "groups_update" on public.groups for update
  using (public.is_group_admin(id)) with check (public.is_group_admin(id));

-- Everyone can still edit names and payment links, but only the functions above can archive people.
revoke update on public.members from anon, authenticated;
grant update (name, pay_link) on public.members to anon, authenticated;

-- A phone can't claim a removed person.
drop policy if exists "devices_update_own" on public.group_devices;
create policy "devices_update_own" on public.group_devices for update
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid() and (
      member_id is null or exists (
        select 1 from public.members m
        where m.id = member_id and m.group_id = group_devices.group_id and not m.archived
      )
    )
  );

-- Deleting: admins can delete anything; everyone else only what they added.
drop policy if exists "tx_delete" on public.transactions;
create policy "tx_delete" on public.transactions for delete using (
  public.is_group_admin(group_id) or created_by = (
    select d.member_id from public.group_devices d
    where d.group_id = transactions.group_id and d.user_id = auth.uid()
  )
);

-- ───────────── Personal spending (private to each phone's sign-in) ─────────────

create table if not exists public.personal_expenses (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid(),
  description text not null default '' check (char_length(description) <= 120),
  category    text not null default 'other',
  amount      numeric(14,2) not null check (amount > 0),
  currency    text not null,
  fx_rate     numeric(20,10) not null default 1 check (fx_rate > 0),
  date        date not null default current_date,
  notes       text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists personal_expenses_user_idx on public.personal_expenses(user_id, date desc);
alter table public.personal_expenses enable row level security;
drop policy if exists "personal_own" on public.personal_expenses;
create policy "personal_own" on public.personal_expenses for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create table if not exists public.personal_settings (
  user_id     uuid primary key default auth.uid(),
  currency    text not null default 'GBP',
  budgets     jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);
alter table public.personal_settings enable row level security;
drop policy if exists "settings_own" on public.personal_settings;
create policy "settings_own" on public.personal_settings for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ───────────── Push notifications ─────────────

create table if not exists public.push_subscriptions (
  endpoint    text primary key,
  user_id     uuid not null default auth.uid(),
  p256dh      text not null,
  auth        text not null,
  created_at  timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push_own" on public.push_subscriptions;
create policy "push_own" on public.push_subscriptions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Phones to notify: those linked to the given people in a group you belong to, except your own.
drop function if exists public.push_targets(uuid, uuid[]);
create or replace function public.push_targets(gid uuid, p_members uuid[])
returns table (endpoint text, p256dh text, auth_key text)
language sql security definer stable set search_path = public as $$
  select distinct s.endpoint, s.p256dh, s.auth as auth_key
  from push_subscriptions s
  join group_devices d on d.user_id = s.user_id
  where public.is_group_member(gid)
    and d.group_id = gid
    and d.member_id = any(p_members)
    and s.user_id <> auth.uid();
$$;

-- Lets the server clean up subscriptions the browser has expired.
create or replace function public.drop_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint;
$$;
