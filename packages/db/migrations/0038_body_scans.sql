-- Schema v38: body scans. The measurements from a LiDAR scan go in
-- measurements like tape ones; this keeps the outlines (front and side, rows of
-- whole centimetres, a few KB) so one scan can be drawn over another. A body
-- shape is as private as a progress photo: only ever yours, never shared, and
-- Bell never reads it.
create table body_scans (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default app_user_id() references users(id) on delete cascade,
  date       date not null,
  sites      jsonb not null,
  front      jsonb not null check (octet_length(front::text) < 60000),
  side       jsonb check (octet_length(side::text) < 60000),
  created_at timestamptz not null default now(),
  unique (user_id, date)
);

alter table body_scans enable row level security;
alter table body_scans force row level security;
create policy body_scans_own on body_scans for all
  using (user_id = app_user_id() and is_self())
  with check (user_id = app_user_id() and is_self());
grant select, insert, update, delete on body_scans to forkbell_app;
