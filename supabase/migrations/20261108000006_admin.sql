-- Platform admin dashboard. Admins get aggregate counts and family names only.
-- Being an admin grants no access to any event, itinerary, or document.
create table public.platform_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
-- No policies and no grants: clients cannot read or change this table.
revoke all on public.platform_admins from anon, authenticated;

create function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from platform_admins where user_id = auth.uid())
$$;

create function public.admin_stats() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then
    raise exception 'You do not have permission to view this page.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'users', (select count(*) from profiles),
    'families', (select count(*) from workspaces),
    'events', (select count(*) from events),
    'upcoming_events', (select count(*) from events where end_date >= current_date and archived_at is null),
    'new_users_7d', (select count(*) from profiles where created_at > now() - interval '7 days'),
    'new_users_30d', (select count(*) from profiles where created_at > now() - interval '30 days'),
    'active_users_7d', (select count(distinct actor_id) from activity_log where created_at > now() - interval '7 days'),
    'active_users_30d', (select count(distinct actor_id) from activity_log where created_at > now() - interval '30 days'),
    'signups_by_week', (
      select jsonb_agg(jsonb_build_object('week', w::date, 'count',
        (select count(*) from profiles p where p.created_at >= w and p.created_at < w + interval '7 days')) order by w desc)
      from generate_series(date_trunc('week', now()) - interval '7 weeks', date_trunc('week', now()), interval '1 week') w
    ),
    'families_list', coalesce((
      select jsonb_agg(f order by f.last_activity desc nulls last)
      from (
        select w.id, w.name, w.created_at,
          (select count(*) from workspace_members m where m.workspace_id = w.id and m.role <> 'guest') as members,
          (select count(*) from workspace_members m where m.workspace_id = w.id and m.role = 'guest') as guests,
          (select count(*) from events e where e.workspace_id = w.id) as events,
          (select max(a.created_at) from activity_log a join events e on e.id = a.event_id where e.workspace_id = w.id) as last_activity
        from workspaces w limit 500
      ) f
    ), '[]'::jsonb)
  );
end $$;

revoke execute on function public.is_platform_admin() from public, anon;
revoke execute on function public.admin_stats() from public, anon;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.admin_stats() to authenticated;

insert into public.platform_admins (user_id)
select id from auth.users where lower(email) = 'merchull@gmail.com'
on conflict do nothing;

-- Confirms the admin was added: this should return 1.
select count(*) as admins_added from public.platform_admins;
