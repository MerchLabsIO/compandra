-- Group chat for each event. Everyone who can open the event can read and post.
-- @mentions notify the person mentioned; the message itself stays visible to everyone.

-- Everyone who can open an event: its members, plus the family for family-visible events,
-- plus family owners. Internal helper; not callable by clients.
create function public.event_audience(p_event uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select em.user_id from event_members em where em.event_id = p_event
  union
  select wm.user_id from workspace_members wm join events e on e.workspace_id = wm.workspace_id
    where e.id = p_event and ((e.visibility = 'workspace' and wm.role <> 'guest') or wm.role = 'owner')
$$;
revoke execute on function public.event_audience(uuid) from public, anon, authenticated;

create table public.event_messages (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  body text not null default '',
  mentions uuid[] not null default '{}',
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (deleted_at is not null or char_length(body) between 1 and 4000),
  check (cardinality(mentions) <= 20)
);
create index event_messages_event_idx on public.event_messages(event_id, created_at desc);

alter table public.event_messages enable row level security;
create policy event_messages_select on public.event_messages for select to authenticated
  using (public.can_view_event(event_id));
create policy event_messages_insert on public.event_messages for insert to authenticated
  with check (public.can_view_event(event_id) and created_by = auth.uid());
-- The only update is the author deleting their own message (enforced by the guard below).
create policy event_messages_update on public.event_messages for update to authenticated
  using (created_by = auth.uid()) with check (created_by = auth.uid());
revoke all on public.event_messages from anon;
grant select, insert, update on public.event_messages to authenticated;

-- People who can be @mentioned in an event's chat.
create function public.chat_members(p_event uuid) returns table (user_id uuid, display_name text, avatar_url text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.can_view_event(p_event) then
    raise exception 'You do not have access to this event.' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(p.display_name, ''), split_part(coalesce(p.email, ''), '@', 1), 'Family member'), p.avatar_url
    from public.event_audience(p_event) a(uid) join profiles p on p.id = a.uid
    order by 2;
end $$;

create function public.guard_event_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    new.body := btrim(new.body);
    new.created_at := now();
    new.deleted_at := null;
    -- Only people who can see the event can be mentioned, and never yourself.
    new.mentions := coalesce(array(
      select distinct m from unnest(new.mentions) m
      where m is distinct from new.created_by and m in (select public.event_audience(new.event_id))
    ), '{}');
    return new;
  end if;
  if old.deleted_at is not null or new.deleted_at is null
     or (new.event_id, new.created_by, new.created_at) is distinct from (old.event_id, old.created_by, old.created_at) then
    raise exception 'Messages can only be deleted by the person who sent them.' using errcode = '42501';
  end if;
  new.deleted_at := now();
  new.body := '';
  new.mentions := '{}';
  return new;
end $$;
create trigger guard before insert or update on public.event_messages
  for each row execute function public.guard_event_message();

create function public.notify_mentions() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_event text; v_actor text;
begin
  if cardinality(new.mentions) = 0 then return new; end if;
  select title into v_event from events where id = new.event_id;
  select coalesce(nullif(display_name, ''), 'Someone') into v_actor from profiles where id = new.created_by;
  insert into notifications (user_id, event_id, actor_id, kind, title, body, link)
  select p.id, new.event_id, new.created_by, 'mention', v_actor || ' mentioned you in ' || v_event,
    left(new.body, 160), '/events/' || new.event_id || '/chat'
  from profiles p
  where p.id = any(new.mentions)
    and coalesce((p.notification_prefs->>'mentions')::boolean, true);
  return new;
end $$;
create trigger notify after insert on public.event_messages
  for each row execute function public.notify_mentions();

-- Unread chat per event.
alter table public.event_reads add column if not exists chat_seen_at timestamptz;
alter table public.event_reads alter column last_seen_at drop not null;

create function public.unread_chat() returns table (event_id uuid, unread integer, mentioned boolean)
language sql stable security invoker set search_path = public, pg_temp as $$
  select m.event_id, count(*)::integer, bool_or(auth.uid() = any(m.mentions))
  from event_messages m
  left join event_reads r on r.event_id = m.event_id and r.user_id = auth.uid()
  where m.created_by is distinct from auth.uid() and m.deleted_at is null
    and m.created_at > coalesce(r.chat_seen_at, now() - interval '14 days')
    and m.created_at > now() - interval '60 days'
  group by m.event_id
$$;

create function public.mark_chat_seen(p_event uuid) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if not public.can_view_event(p_event) then
    raise exception 'You do not have access to this event.' using errcode = '42501';
  end if;
  insert into event_reads (user_id, event_id, last_seen_at, chat_seen_at) values (auth.uid(), p_event, null, now())
    on conflict (user_id, event_id) do update set chat_seen_at = now();
  update notifications set read_at = now()
    where user_id = auth.uid() and event_id = p_event and kind = 'mention' and read_at is null;
end $$;

alter publication supabase_realtime add table public.event_messages;

revoke execute on function public.guard_event_message(), public.notify_mentions() from public, anon, authenticated;
revoke execute on function public.chat_members(uuid), public.unread_chat(), public.mark_chat_seen(uuid) from public, anon;
grant execute on function public.chat_members(uuid), public.unread_chat(), public.mark_chat_seen(uuid) to authenticated;
