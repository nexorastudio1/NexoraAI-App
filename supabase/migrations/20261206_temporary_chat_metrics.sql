-- Record successful Temporary Chat request counts without saving prompt content.
-- Apply after 20261205_admin_platform_metrics.sql.

alter table public.user_activity drop constraint if exists user_activity_activity_type_check;
alter table public.user_activity
  add constraint user_activity_activity_type_check check (activity_type in (
    'account_created', 'login', 'logout', 'password_updated',
    'profile_updated', 'avatar_uploaded', 'avatar_removed',
    'chat', 'temporary_chat', 'web_search', 'upload',
    'image_generation', 'account_status_changed'
  ));

drop policy if exists "Users write their own activity" on public.user_activity;
create policy "Users write their own activity"
  on public.user_activity for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (actor_user_id is null or actor_user_id = (select auth.uid()))
    and activity_type in (
      'logout', 'password_updated', 'profile_updated',
      'avatar_uploaded', 'avatar_removed', 'chat', 'temporary_chat',
      'web_search', 'upload', 'image_generation'
    )
    and (select public.is_nexora_account_active())
  );

create or replace function public.nexora_admin_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  stats jsonb;
  conversation_count bigint;
  message_count bigint;
  login_count bigint;
  generated_image_count bigint;
  temporary_chat_count bigint;
begin
  if not (select public.is_nexora_admin()) then
    raise insufficient_privilege using message = 'Administrator access is required.';
  end if;

  select coalesce(sum(
    case when jsonb_typeof(workspace.data -> 'conversations') = 'array'
      then jsonb_array_length(workspace.data -> 'conversations') else 0 end
  ), 0)::bigint
  into conversation_count
  from public.user_workspaces as workspace;

  select coalesce(sum(
    case when jsonb_typeof(conversation.value -> 'messages') = 'array'
      then jsonb_array_length(conversation.value -> 'messages') else 0 end
  ), 0)::bigint
  into message_count
  from public.user_workspaces as workspace
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(workspace.data -> 'conversations') = 'array'
      then workspace.data -> 'conversations' else '[]'::jsonb end
  ) as conversation(value);

  select count(*) into login_count
  from public.user_activity as activity
  where activity.activity_type = 'login';

  select count(*) into generated_image_count
  from public.user_activity as activity
  where activity.activity_type = 'image_generation';

  select count(*) into temporary_chat_count
  from public.user_activity as activity
  where activity.activity_type = 'temporary_chat';

  select jsonb_build_object(
    'totalAccounts', count(profile.id),
    'verifiedAccounts', count(profile.id) filter (where auth_user.email_confirmed_at is not null),
    'unverifiedAccounts', count(profile.id) filter (where auth_user.email_confirmed_at is null),
    'activeAccounts', count(profile.id) filter (where profile.account_status = 'active'),
    'suspendedAccounts', count(profile.id) filter (where profile.account_status = 'suspended'),
    'totalLogins', login_count,
    'totalConversations', conversation_count,
    'totalMessages', message_count,
    'totalGeneratedImages', generated_image_count,
    'totalTemporaryChats', temporary_chat_count,
    'createdLast30Days', count(profile.id) filter (where profile.created_at >= now() - interval '30 days'),
    'loggedInLast30Days', count(profile.id) filter (where profile.last_login_at >= now() - interval '30 days')
  )
  into stats
  from public.profiles as profile
  left join auth.users as auth_user on auth_user.id = profile.id;

  return stats;
end;
$$;

revoke all on function public.nexora_admin_stats() from public, anon;
grant execute on function public.nexora_admin_stats() to authenticated;
