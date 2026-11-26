-- General-purpose checklists on every event: Grocery, Supplies, Places To Visit, or anything else.
create table public.event_lists (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  position double precision not null default 0,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, event_id)
);
create index event_lists_event_idx on public.event_lists(event_id);

create table public.event_list_items (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  list_id uuid not null,
  name text not null check (char_length(name) between 1 and 200),
  notes text,
  is_done boolean not null default false,
  done_by uuid references public.profiles(id) on delete set null,
  done_at timestamptz,
  position double precision not null default 0,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (list_id, event_id) references public.event_lists(id, event_id) on delete cascade
);
create index event_list_items_list_idx on public.event_list_items(list_id, position);
create index event_list_items_event_idx on public.event_list_items(event_id);

alter table public.event_lists enable row level security;
create policy event_lists_select on public.event_lists for select to authenticated using (public.can_view_event(event_id));
create policy event_lists_insert on public.event_lists for insert to authenticated with check (public.can_edit_event(event_id));
create policy event_lists_update on public.event_lists for update to authenticated using (public.can_edit_event(event_id)) with check (public.can_edit_event(event_id));
create policy event_lists_delete on public.event_lists for delete to authenticated using (public.can_edit_event(event_id));

-- Anyone on the event can check items off; only editors change them otherwise (see guard).
alter table public.event_list_items enable row level security;
create policy eli_select on public.event_list_items for select to authenticated using (public.can_view_event(event_id));
create policy eli_insert on public.event_list_items for insert to authenticated with check (public.can_edit_event(event_id));
create policy eli_update on public.event_list_items for update to authenticated using (public.can_view_event(event_id)) with check (public.can_view_event(event_id));
create policy eli_delete on public.event_list_items for delete to authenticated using (public.can_edit_event(event_id));

revoke all on public.event_lists, public.event_list_items from anon;
grant select, insert, update, delete on public.event_lists, public.event_list_items to authenticated;

create function public.guard_list_item() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  if new.is_done is distinct from old.is_done then
    new.done_by := case when new.is_done then auth.uid() end;
    new.done_at := case when new.is_done then now() end;
  end if;
  if auth.uid() is not null and public.event_role(old.event_id) = 'viewer' and (new.name, new.notes, new.list_id, new.position)
     is distinct from (old.name, old.notes, old.list_id, old.position) then
    raise exception 'Viewers can only check items off.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard_list_item before update on public.event_list_items for each row execute function public.guard_list_item();
create trigger touch before update on public.event_lists for each row execute function public.touch_row();

create trigger log after insert or update or delete on public.event_lists for each row execute function public.log_activity('list','name','false');
create trigger log after insert or update or delete on public.event_list_items for each row execute function public.log_activity('list','name','true');

revoke execute on function public.guard_list_item() from public, anon;

-- Duplicating an event now carries its lists, all unchecked.
create or replace function public.duplicate_event(p_event uuid, p_title text, p_start date) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare s events; v_new uuid; v_uid uuid := auth.uid(); v_shift int; v_list record; v_new_list uuid;
begin
  select * into s from events where id = p_event;
  if not found or not public.can_view_event(p_event) or public.workspace_role(s.workspace_id) not in ('owner','editor') then
    raise exception 'You do not have permission to duplicate this event.' using errcode = '42501';
  end if;
  v_shift := p_start - s.start_date;
  insert into events (workspace_id, title, event_type, destination, description, start_date, end_date, timezone, primary_venue,
      notes, cover_scene, visibility, modules, pinned_modules, created_by, updated_by)
  values (s.workspace_id, p_title, s.event_type, s.destination, s.description, p_start, s.end_date + v_shift, s.timezone,
      s.primary_venue, s.notes, s.cover_scene, s.visibility, s.modules, s.pinned_modules, v_uid, v_uid)
  returning id into v_new;
  insert into event_members (event_id, user_id, role, created_by)
    select v_new, user_id, role, v_uid from event_members where event_id = p_event;
  insert into event_members (event_id, user_id, role, created_by) values (v_new, v_uid, 'editor', v_uid) on conflict do nothing;
  insert into event_participants (event_id, display_name, is_child, created_by)
    select v_new, display_name, is_child, v_uid from event_participants where event_id = p_event and user_id is null;
  insert into itinerary_items (event_id, event_day_id, title, description, start_time, end_time, is_all_day, location_name, address,
      category, notes, is_optional, reminder_minutes, position, created_by)
    select v_new, nd.id, i.title, i.description, i.start_time, i.end_time, i.is_all_day, i.location_name, i.address,
      i.category, i.notes, i.is_optional, i.reminder_minutes, i.position, v_uid
    from itinerary_items i
    left join event_days od on od.id = i.event_day_id
    left join event_days nd on nd.event_id = v_new and nd.day_date = od.day_date + v_shift
    where i.event_id = p_event and i.source_type is null;
  for v_list in select * from packing_lists where event_id = p_event loop
    insert into packing_lists (event_id, name, kind, position, created_by)
      values (v_new, v_list.name, v_list.kind, v_list.position, v_uid) returning id into v_new_list;
    insert into packing_items (event_id, list_id, name, category, quantity, notes, position, created_by)
      select v_new, v_new_list, name, category, quantity, notes, position, v_uid from packing_items where list_id = v_list.id;
  end loop;
  for v_list in select * from event_lists where event_id = p_event loop
    insert into event_lists (event_id, name, position, created_by)
      values (v_new, v_list.name, v_list.position, v_uid) returning id into v_new_list;
    insert into event_list_items (event_id, list_id, name, notes, position, created_by)
      select v_new, v_new_list, name, notes, position, v_uid from event_list_items where list_id = v_list.id;
  end loop;
  insert into tasks (event_id, title, description, priority, created_by)
    select v_new, title, description, priority, v_uid from tasks where event_id = p_event;
  insert into notes (event_id, title, body, is_pinned, created_by)
    select v_new, title, body, is_pinned, v_uid from notes where event_id = p_event;
  return v_new;
end $$;
