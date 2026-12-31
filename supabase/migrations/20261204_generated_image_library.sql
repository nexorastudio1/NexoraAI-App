-- Private, per-account storage and history for images created by Nexora.
-- Apply after 20261201_admin_security_audit.sql.

alter table public.user_activity drop constraint if exists user_activity_activity_type_check;
alter table public.user_activity
  add constraint user_activity_activity_type_check check (activity_type in (
    'account_created', 'login', 'logout', 'password_updated',
    'profile_updated', 'avatar_uploaded', 'avatar_removed',
    'chat', 'web_search', 'upload', 'image_generation', 'account_status_changed'
  ));

drop policy if exists "Users write their own activity" on public.user_activity;
create policy "Users write their own activity"
  on public.user_activity for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (actor_user_id is null or actor_user_id = (select auth.uid()))
    and activity_type in (
      'logout', 'password_updated', 'profile_updated',
      'avatar_uploaded', 'avatar_removed', 'chat', 'web_search', 'upload', 'image_generation'
    )
    and (select public.is_nexora_account_active())
  );

create table if not exists public.generated_images (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  prompt text not null check (char_length(prompt) between 1 and 3000),
  model text not null check (char_length(model) between 1 and 120),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  storage_path text not null unique,
  created_at timestamptz not null default now(),
  constraint generated_images_path_owner check (storage_path like user_id::text || '/%')
);

create index if not exists generated_images_user_created_idx
  on public.generated_images (user_id, created_at desc);

alter table public.generated_images enable row level security;
revoke all on public.generated_images from public, anon, authenticated;
grant select, insert, delete on public.generated_images to authenticated;

drop policy if exists "Users read their own generated images" on public.generated_images;
create policy "Users read their own generated images"
  on public.generated_images for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));

drop policy if exists "Users save their own generated images" on public.generated_images;
create policy "Users save their own generated images"
  on public.generated_images for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));

drop policy if exists "Users delete their own generated images" on public.generated_images;
create policy "Users delete their own generated images"
  on public.generated_images for delete to authenticated
  using (user_id = (select auth.uid()) and (select public.is_nexora_account_active()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'generated-images',
  'generated-images',
  false,
  26214400,
  array['image/png', 'image/jpeg', 'image/webp']::text[]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users read their own generated image files" on storage.objects;
create policy "Users read their own generated image files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'generated-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_nexora_account_active())
  );

drop policy if exists "Users upload their own generated image files" on storage.objects;
create policy "Users upload their own generated image files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'generated-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_nexora_account_active())
  );

drop policy if exists "Users delete their own generated image files" on storage.objects;
create policy "Users delete their own generated image files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'generated-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_nexora_account_active())
  );
