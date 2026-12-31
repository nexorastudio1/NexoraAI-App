-- Admin roles, account metadata, search history, activity audit, and restrictive RLS.
-- Apply after supabase/schema.sql in the Supabase SQL Editor.

alter table public.profiles
  add column if not exists email text,
  add column if not exists username text,
  add column if not exists account_status text not null default 'active',
  add column if not exists last_login_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_account_status_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_account_status_check
      check (account_status in ('active', 'suspended'));
  end if;
end;
$$;

create table if not exists public.user_roles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'admin' check (role = 'admin'),
  created_at timestamptz not null default now()
);

create table if not exists public.search_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  query text not null check (char_length(query) between 1 and 1000),
  search_type text not null default 'web' check (search_type in ('web', 'news', 'docs', 'other')),
  created_at timestamptz not null default now()
);

create table if not exists public.user_activity (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  activity_type text not null check (activity_type in (
    'account_created', 'login', 'logout', 'password_updated',
    'profile_updated', 'avatar_uploaded', 'avatar_removed',
    'chat', 'web_search', 'upload', 'account_status_changed'
  )),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists profiles_email_lower_idx
  on public.profiles (lower(email) text_pattern_ops) where email is not null;
create index if not exists profiles_username_lower_idx
  on public.profiles (lower(username) text_pattern_ops) where username is not null;
create index if not exists profiles_display_name_lower_idx
  on public.profiles (lower(display_name) text_pattern_ops);
create index if not exists profiles_created_at_idx
  on public.profiles (created_at desc);
create index if not exists profiles_last_login_at_idx
  on public.profiles (last_login_at desc nulls last);
create index if not exists profiles_account_status_idx
  on public.profiles (account_status, created_at desc);
create index if not exists search_history_user_created_idx
  on public.search_history (user_id, created_at desc);
create index if not exists search_history_created_idx
  on public.search_history (created_at desc);
create index if not exists user_activity_user_created_idx
  on public.user_activity (user_id, created_at desc);
create index if not exists user_activity_created_idx
  on public.user_activity (created_at desc);
create index if not exists user_activity_type_created_idx
  on public.user_activity (activity_type, created_at desc);

insert into public.profiles (id, email, username, created_at, last_login_at)
select
  auth_user.id,
  auth_user.email,
  nullif(auth_user.raw_user_meta_data ->> 'username', ''),
  auth_user.created_at,
  auth_user.last_sign_in_at
from auth.users as auth_user
on conflict (id) do update set
  email = excluded.email,
  username = coalesce(public.profiles.username, excluded.username),
  created_at = excluded.created_at,
  last_login_at = coalesce(public.profiles.last_login_at, excluded.last_login_at);

create or replace function public.is_nexora_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_roles as user_role
    where user_role.user_id = (select auth.uid())
      and user_role.role = 'admin'
  );
$$;
revoke all on function public.is_nexora_admin() from public, anon;
grant execute on function public.is_nexora_admin() to authenticated;

create or replace function public.is_nexora_account_active()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as profile
    where profile.id = (select auth.uid())
      and profile.account_status = 'active'
  );
$$;
revoke all on function public.is_nexora_account_active() from public, anon;
grant execute on function public.is_nexora_account_active() to authenticated;

alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, username, avatar_path) on public.profiles to authenticated;
drop policy if exists "Users read their own profile" on public.profiles;
drop policy if exists "Users insert their own profile" on public.profiles;
drop policy if exists "Users update their own profile" on public.profiles;
drop policy if exists "Profiles are private to their owner and admins" on public.profiles;
drop policy if exists "Owners update editable profile fields" on public.profiles;
create policy "Profiles are private to their owner and admins"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_nexora_admin()));
create policy "Owners update editable profile fields"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()) and (select public.is_nexora_account_active()))
  with check (id = (select auth.uid()) and (select public.is_nexora_account_active()));

alter table public.user_roles enable row level security;
revoke all on public.user_roles from anon, authenticated;
grant select on public.user_roles to authenticated;
drop policy if exists "Users read their own role" on public.user_roles;
drop policy if exists "Users and admins can read roles" on public.user_roles;
create policy "Users and admins can read roles"
  on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_nexora_admin()));

alter table public.user_workspaces enable row level security;
drop policy if exists "Users read their own workspace" on public.user_workspaces;
drop policy if exists "Users insert their own workspace" on public.user_workspaces;
drop policy if exists "Users update their own workspace" on public.user_workspaces;
create policy "Active users read their own workspace"
  on public.user_workspaces for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));
create policy "Active users insert their own workspace"
  on public.user_workspaces for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));
create policy "Active users update their own workspace"
  on public.user_workspaces for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_nexora_account_active()))
  with check (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));

alter table public.search_history enable row level security;
revoke all on public.search_history from anon, authenticated;
grant select, insert, delete on public.search_history to authenticated;
drop policy if exists "Users read their own search history" on public.search_history;
drop policy if exists "Users add their own search history" on public.search_history;
drop policy if exists "Users delete their own search history" on public.search_history;
drop policy if exists "Users and admins read search history" on public.search_history;
create policy "Users and admins read search history"
  on public.search_history for select to authenticated
  using (
    (user_id = (select auth.uid()) and (select public.is_nexora_account_active()))
    or (select public.is_nexora_admin())
  );
create policy "Users add their own search history"
  on public.search_history for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));
create policy "Users delete their own search history"
  on public.search_history for delete to authenticated
  using (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));

alter table public.user_activity enable row level security;
revoke all on public.user_activity from anon, authenticated;
grant select, insert on public.user_activity to authenticated;
grant usage on sequence public.user_activity_id_seq to authenticated;
drop policy if exists "Users read their own activity" on public.user_activity;
drop policy if exists "Users write their own activity" on public.user_activity;
drop policy if exists "Users and admins read activity" on public.user_activity;
create policy "Users and admins read activity"
  on public.user_activity for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_nexora_admin()));
create policy "Users write their own activity"
  on public.user_activity for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (actor_user_id is null or actor_user_id = (select auth.uid()))
    and activity_type in (
      'logout', 'password_updated', 'profile_updated',
      'avatar_uploaded', 'avatar_removed', 'chat', 'web_search', 'upload'
    )
    and (select public.is_nexora_account_active())
  );

create or replace function public.create_nexora_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, username, display_name, created_at)
  values (
    new.id,
    new.email,
    nullif(new.raw_user_meta_data ->> 'username', ''),
    coalesce(
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      ''
    ),
    new.created_at
  )
  on conflict (id) do update set
    email = excluded.email,
    username = coalesce(public.profiles.username, excluded.username),
    display_name = case
      when public.profiles.display_name = '' then excluded.display_name
      else public.profiles.display_name
    end;

  insert into public.user_activity (user_id, activity_type)
  values (new.id, 'account_created');
  return new;
end;
$$;
revoke all on function public.create_nexora_profile() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_nexora_profile on auth.users;
create trigger on_auth_user_created_nexora_profile
  after insert on auth.users
  for each row execute procedure public.create_nexora_profile();

create or replace function public.sync_nexora_profile_from_auth()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set email = new.email,
      username = coalesce(nullif(new.raw_user_meta_data ->> 'username', ''), username),
      last_login_at = coalesce(new.last_sign_in_at, last_login_at),
      updated_at = now()
  where id = new.id;
  if new.last_sign_in_at is not null and new.last_sign_in_at is distinct from old.last_sign_in_at then
    insert into public.user_activity (user_id, activity_type, created_at)
    values (new.id, 'login', new.last_sign_in_at);
  end if;
  return new;
end;
$$;
revoke all on function public.sync_nexora_profile_from_auth() from public, anon, authenticated;
drop trigger if exists on_auth_user_updated_nexora_profile on auth.users;
create trigger on_auth_user_updated_nexora_profile
  after update of email, raw_user_meta_data, last_sign_in_at on auth.users
  for each row execute procedure public.sync_nexora_profile_from_auth();

drop trigger if exists on_nexora_login_update_last_login on public.user_activity;
drop function if exists public.update_nexora_last_login();

create or replace function public.nexora_admin_search_accounts(
  p_query text default '',
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  id uuid,
  email text,
  username text,
  display_name text,
  account_status text,
  created_at timestamptz,
  last_login_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_query text := lower(trim(coalesce(p_query, '')));
begin
  if not (select public.is_nexora_admin()) then
    raise insufficient_privilege using message = 'Administrator access is required.';
  end if;
  if char_length(v_query) > 120 then
    raise invalid_parameter_value using message = 'Search text is too long.';
  end if;
  v_query := replace(replace(replace(v_query, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_');

  return query
    select profile.id, profile.email, profile.username, profile.display_name,
      profile.account_status, profile.created_at, profile.last_login_at
    from public.profiles as profile
    where v_query = ''
      or lower(coalesce(profile.email, '')) like v_query || '%' escape E'\\'
      or lower(coalesce(profile.username, '')) like v_query || '%' escape E'\\'
      or lower(coalesce(profile.display_name, '')) like v_query || '%' escape E'\\'
    order by profile.created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 100))
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;
revoke all on function public.nexora_admin_search_accounts(text, integer, integer) from public, anon;
grant execute on function public.nexora_admin_search_accounts(text, integer, integer) to authenticated;

create or replace function public.nexora_admin_stats()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  stats jsonb;
begin
  if not (select public.is_nexora_admin()) then
    raise insufficient_privilege using message = 'Administrator access is required.';
  end if;
  select jsonb_build_object(
    'totalAccounts', count(*),
    'activeAccounts', count(*) filter (where account_status = 'active'),
    'suspendedAccounts', count(*) filter (where account_status = 'suspended'),
    'createdLast30Days', count(*) filter (where created_at >= now() - interval '30 days'),
    'loggedInLast30Days', count(*) filter (where last_login_at >= now() - interval '30 days')
  )
  into stats
  from public.profiles;
  return stats;
end;
$$;
revoke all on function public.nexora_admin_stats() from public, anon;
grant execute on function public.nexora_admin_stats() to authenticated;

create or replace function public.nexora_admin_set_account_status(p_user_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_nexora_admin()) then
    raise insufficient_privilege using message = 'Administrator access is required.';
  end if;
  if p_status not in ('active', 'suspended') then
    raise invalid_parameter_value using message = 'Account status must be active or suspended.';
  end if;
  if p_user_id = (select auth.uid()) then
    raise invalid_parameter_value using message = 'Administrators cannot change their own account status.';
  end if;
  if exists (select 1 from public.user_roles where user_id = p_user_id) then
    raise insufficient_privilege using message = 'Administrator accounts cannot be suspended here.';
  end if;

  update public.profiles
  set account_status = p_status, updated_at = now()
  where id = p_user_id;
  if not found then
    raise no_data_found using message = 'Account not found.';
  end if;

  insert into public.user_activity (user_id, actor_user_id, activity_type, details)
  values (p_user_id, (select auth.uid()), 'account_status_changed', jsonb_build_object('status', p_status));
end;
$$;
revoke all on function public.nexora_admin_set_account_status(uuid, text) from public, anon;
grant execute on function public.nexora_admin_set_account_status(uuid, text) to authenticated;
