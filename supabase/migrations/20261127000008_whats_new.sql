-- What's New: per-event "last seen" markers, unseen-activity counts, and grouped notifications
-- when someone adds something to an event. Reads the existing activity_log; no new history is kept.

create table public.event_reads (
  user_id uuid not null references public.profiles(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  primary key (user_id, event_id)
);
alter table public.event_reads enable row level security;
create policy event_reads_select on public.event_reads for select to authenticated using (user_id = auth.uid());
create policy event_reads_insert on public.event_reads for insert to authenticated
  with check (user_id = auth.uid() and public.can_view_event(event_id));
create policy event_reads_update on public.event_reads for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_view_event(event_id));
revoke all on public.event_reads from anon;
grant select, insert, update on public.event_reads to authenticated;

-- Repeated additions by the same person fold into one notification.
alter table public.notifications
  add column if not exists group_key text,
  add column if not exists group_count integer not null default 1;
create index if not exists notifications_group_idx on public.notifications(user_id, event_id, group_key) where read_at is null;
create index if not exists activity_log_created_idx on public.activity_log(created_at desc);

-- A log entry is "news" when a person did something others would want to know about.
-- Quiet entries (checkmarks, reordering, linked agenda copies) are skipped, except new
-- packing items, list items and comments, which are quiet only to keep the overview tidy.
create function public.is_news(a public.activity_log) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select a.actor_id is not null and a.entity_type <> 'member'
    and (not a.is_quiet or (a.action = 'created' and a.entity_type in ('packing', 'list', 'comment')))
$$;

-- Unseen news per event for the caller. SECURITY INVOKER: RLS limits it to events they can open.
-- Events never opened count the last 14 days.
create function public.unseen_activity() returns table (event_id uuid, unseen integer)
language sql stable security invoker set search_path = public, pg_temp as $$
  select a.event_id, count(*)::integer
  from activity_log a
  left join event_reads r on r.event_id = a.event_id and r.user_id = auth.uid()
  where a.actor_id is distinct from auth.uid()
    and a.created_at > coalesce(r.last_seen_at, now() - interval '14 days')
    and a.created_at > now() - interval '60 days'
    and public.is_news(a)
  group by a.event_id
$$;

-- Marks an event as seen and returns when it was last seen before (null if never).
create function public.mark_event_seen(p_event uuid) returns timestamptz
language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_prev timestamptz;
begin
  if not public.can_view_event(p_event) then
    raise exception 'You do not have access to this event.' using errcode = '42501';
  end if;
  select last_seen_at into v_prev from event_reads where user_id = auth.uid() and event_id = p_event;
  insert into event_reads (user_id, event_id, last_seen_at) values (auth.uid(), p_event, now())
    on conflict (user_id, event_id) do update set last_seen_at = now();
  -- Reading What's New also clears that event's activity notifications.
  update notifications set read_at = now()
    where user_id = auth.uid() and event_id = p_event and kind = 'new_activity' and read_at is null;
  return v_prev;
end $$;

create function public.news_label(p_type text, p_summary text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case p_type
    when 'itinerary' then coalesce(p_summary, 'an activity')
    when 'travel' then 'a travel booking'
    when 'stay' then 'Stay: ' || coalesce(p_summary, '')
    when 'competition' then 'Session: ' || coalesce(p_summary, '')
    when 'packing' then 'Packing: ' || coalesce(p_summary, '')
    when 'list' then 'List: ' || coalesce(p_summary, '')
    when 'task' then 'Task: ' || coalesce(p_summary, '')
    when 'note' then 'Note: ' || coalesce(nullif(p_summary, ''), 'untitled')
    when 'document' then 'Document: ' || coalesce(p_summary, '')
    when 'participant' then 'Person: ' || coalesce(p_summary, '')
    else coalesce(p_summary, 'something') end
$$;

create function public.notify_activity() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event text; v_actor text; v_key text := 'activity:' || coalesce(new.actor_id::text, '');
  v_label text := left(public.news_label(new.entity_type, new.summary), 140);
  v_created boolean := new.entity_type = 'event';
  v_link text := '/events/' || new.event_id || '/updates';
  r record; v_n integer;
begin
  -- Comments and task assignments already send their own notifications.
  if new.action <> 'created' or new.entity_type = 'comment' or not public.is_news(new) then return new; end if;
  select title into v_event from events where id = new.event_id;
  if v_event is null then return new; end if;
  select coalesce(nullif(display_name, ''), 'Someone') into v_actor from profiles where id = new.actor_id;
  for r in
    select distinct a.user_id from (
      select em.user_id from event_members em where em.event_id = new.event_id
      union
      select wm.user_id from workspace_members wm join events e on e.workspace_id = wm.workspace_id
        where e.id = new.event_id and ((e.visibility = 'workspace' and wm.role <> 'guest') or wm.role = 'owner')
    ) a join profiles p on p.id = a.user_id
    where a.user_id <> new.actor_id
      and coalesce((p.notification_prefs->>'new_activity')::boolean, true)
  loop
    if new.entity_type = 'task' and exists (select 1 from tasks t where t.id = new.entity_id and t.assignee_id = r.user_id) then
      continue;
    end if;
    update notifications n set
        group_count = n.group_count + 1,
        title = case when n.title like '% created %' then n.title else v_actor || ' added to ' || v_event end,
        body = (n.group_count + 1) || ' new items, including ' || v_label,
        created_at = now()
      where n.user_id = r.user_id and n.event_id = new.event_id and n.kind = 'new_activity'
        and n.group_key = v_key and n.read_at is null and n.created_at > now() - interval '3 hours'
      returning n.group_count into v_n;
    if v_n is null then
      insert into notifications (user_id, event_id, actor_id, kind, title, body, link, group_key)
      values (r.user_id, new.event_id, new.actor_id, 'new_activity',
        v_actor || case when v_created then ' created ' else ' added to ' end || v_event,
        case when v_created then 'A new event to plan together' else v_label end, v_link, v_key);
    end if;
    v_n := null;
  end loop;
  return new;
end $$;
create trigger notify_activity after insert on public.activity_log
  for each row execute function public.notify_activity();

revoke execute on function public.notify_activity() from public, anon, authenticated;
revoke execute on function public.unseen_activity(), public.mark_event_seen(uuid) from public, anon;
grant execute on function public.unseen_activity(), public.mark_event_seen(uuid), public.is_news(public.activity_log), public.news_label(text, text) to authenticated;
