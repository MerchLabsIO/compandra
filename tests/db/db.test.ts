// Runs the real migrations' RLS and triggers against Postgres. See docs/TESTING.md.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:54329/compandra';
const c = new pg.Client({ connectionString: url });
const U = { owner: '', editor: '', viewer: '', outsider: '', guest: '' };
let ws = ''; let ev = ''; let priv = '';

async function as<T = any>(uid: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await c.query('begin');
  try {
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid ?? '' })]);
    await c.query(`set local role ${uid ? 'authenticated' : 'anon'}`);
    const r = await c.query(sql, params as any[]);
    await c.query('commit');
    return r.rows;
  } catch (e) { await c.query('rollback'); throw e; }
}
let n = 0;
const mk = async (name: string) => (await c.query(`insert into auth.users(email, raw_user_meta_data) values ($1, $2) returning id`, [`${name}${Date.now()}${n++}@x.test`, { full_name: name }])).rows[0].id as string;
const rpc1 = async (uid: string, sql: string, p: unknown[] = []) => Object.values((await as<any>(uid, sql, p))[0] as object)[0] as any;

beforeAll(async () => {
  await c.connect();
  for (const k of Object.keys(U) as (keyof typeof U)[]) U[k] = await mk(k);
  ws = await rpc1(U.owner, `select create_workspace('Fam')`);
  for (const [uid, role] of [[U.editor, 'editor'], [U.viewer, 'viewer']] as const) {
    const t = await rpc1(U.owner, `select create_invitation($1, 'x@x.test', $2)`, [ws, role]);
    await as(uid, `select accept_invitation($1)`, [t]);
  }
  ev = await rpc1(U.editor, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'Trip', start_date: '2027-03-12', end_date: '2027-03-15', timezone: 'America/New_York' })]);
  priv = await rpc1(U.owner, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'Surprise', start_date: '2027-05-01', end_date: '2027-05-01', visibility: 'private' })]);
});
afterAll(async () => { await c.end(); });

describe('profiles and events', () => {
  it('creates a profile with no email-derived name for Apple private relay', async () => {
    const r = (await c.query(`insert into auth.users(email) values ('abc${Date.now()}@privaterelay.appleid.com') returning id`)).rows[0];
    const p = (await c.query('select display_name from profiles where id=$1', [r.id])).rows[0];
    expect(p.display_name).toBe('');
  });
  it('generates one day per date', async () => {
    expect(await as(U.editor, 'select day_date from event_days where event_id=$1 order by 1', [ev])).toHaveLength(4);
  });
  it('moves items on removed days to Ideas instead of losing them', async () => {
    const e = await rpc1(U.owner, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'S', start_date: '2027-01-01', end_date: '2027-01-03' })]);
    const [day] = await as(U.owner, `select id from event_days where event_id=$1 and day_date='2027-01-03'`, [e]);
    const [it] = await as(U.owner, `insert into itinerary_items(event_id,event_day_id,title) values($1,$2,'X') returning id`, [e, day.id]);
    await as(U.owner, `update events set end_date='2027-01-02' where id=$1`, [e]);
    const [after] = await as(U.owner, 'select event_day_id from itinerary_items where id=$1', [it.id]);
    expect(after.event_day_id).toBeNull();
  });
});

describe('workspace isolation and roles', () => {
  it('outsider sees nothing', async () => {
    expect(await as(U.outsider, 'select id from events')).toHaveLength(0);
    expect(await as(U.outsider, 'select id from itinerary_items')).toHaveLength(0);
    expect(await as(U.outsider, 'select id from workspace_members')).toHaveLength(0);
  });
  it('anon cannot read tables', async () => {
    await expect(as(null, 'select id from events')).rejects.toThrow(/permission denied/);
  });
  it('outsider cannot write into another workspace', async () => {
    await expect(as(U.outsider, `insert into itinerary_items(event_id,title) values($1,'x')`, [ev])).rejects.toThrow(/row-level security/);
    await expect(as(U.outsider, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'H', start_date: '2027-01-01', end_date: '2027-01-01' })])).rejects.toThrow(/permission/);
  });
  it('viewer can read but not write the itinerary', async () => {
    expect(await as(U.viewer, 'select id from events where id=$1', [ev])).toHaveLength(1);
    await expect(as(U.viewer, `insert into itinerary_items(event_id,title) values($1,'x')`, [ev])).rejects.toThrow(/row-level security/);
  });
  it('private event is hidden from non-members but visible to the owner', async () => {
    expect(await as(U.editor, 'select id from events where id=$1', [priv])).toHaveLength(0);
    expect(await as(U.viewer, 'select id from event_days where event_id=$1', [priv])).toHaveLength(0);
    expect(await as(U.owner, 'select id from events where id=$1', [priv])).toHaveLength(1);
  });
  it('only owners delete events', async () => {
    expect(await as(U.editor, 'delete from events where id=$1 returning id', [ev])).toHaveLength(0);
  });
  it('event-only guest sees only that event', async () => {
    const t = await rpc1(U.owner, `select create_invitation($1,'g@x.test','viewer',$2)`, [ws, priv]);
    await as(U.guest, 'select accept_invitation($1)', [t]);
    const seen = await as(U.guest, 'select id from events');
    expect(seen.map((r) => r.id)).toEqual([priv]);
  });
  it('workspace cannot lose its last owner', async () => {
    await expect(as(U.owner, `update workspace_members set role='viewer' where workspace_id=$1 and user_id=$2`, [ws, U.owner])).rejects.toThrow(/at least one owner/);
  });
});

describe('invitations', () => {
  it('stores only a hash and is single use', async () => {
    const t = await rpc1(U.owner, `select create_invitation($1,'n@x.test','viewer')`, [ws]);
    const r = await c.query('select token_hash from workspace_invitations where token_hash=$1', [t]);
    expect(r.rows).toHaveLength(0);
    const u = await mk('a'); const u2 = await mk('b');
    await as(u, 'select accept_invitation($1)', [t]);
    await expect(as(u2, 'select accept_invitation($1)', [t])).rejects.toThrow(/already been used/);
  });
  it('previews for anon, and rejects expired tokens', async () => {
    const t = await rpc1(U.owner, `select create_invitation($1,'n@x.test','viewer')`, [ws]);
    const [p] = await as(null, 'select get_invitation_preview($1) p', [t]);
    expect(p.p.valid).toBe(true);
    await c.query(`update workspace_invitations set expires_at = now() - interval '1 day' where token_hash = encode(sha256(convert_to($1::text,'UTF8')),'hex')`, [t]);
    await expect(as(await mk('c'), 'select accept_invitation($1)', [t])).rejects.toThrow(/no longer valid/);
  });
  it('non-owner cannot create workspace invitations', async () => {
    await expect(as(U.viewer, `select create_invitation($1,'q@x.test','editor')`, [ws])).rejects.toThrow(/permission/);
  });
});

describe('linked itinerary records', () => {
  it('flight creates exactly one item, and edits update it', async () => {
    const [s] = await as(U.editor, `insert into travel_segments(event_id,carrier,flight_number,origin,destination,depart_local,arrive_local,confirmation_number)
      values($1,'Delta','123','ATL','MCO','2027-03-12 08:30','2027-03-12 10:00','ABC') returning id`, [ev]);
    let items = await as(U.editor, 'select * from itinerary_items where travel_segment_id=$1', [s.id]);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Flight Delta 123: ATL → MCO');
    await as(U.editor, `update travel_segments set depart_local='2027-03-13 09:45', arrive_local='2027-03-13 11:00' where id=$1`, [s.id]);
    items = await as(U.editor, 'select i.*, d.day_date::text dd from itinerary_items i join event_days d on d.id=i.event_day_id where travel_segment_id=$1', [s.id]);
    expect(items).toHaveLength(1);
    expect(items[0].start_time).toBe('09:45:00');
    expect(items[0].dd).toBe('2027-03-13');
  });
  it('linked item cannot be edited directly or diverge', async () => {
    const [i] = await as(U.editor, 'select id from itinerary_items where travel_segment_id is not null limit 1');
    await expect(as(U.editor, `update itinerary_items set title='z' where id=$1`, [i.id])).rejects.toThrow(/linked/);
    await expect(as(U.editor, `delete from itinerary_items where id=$1`, [i.id])).rejects.toThrow(/linked/);
    await as(U.editor, `update itinerary_items set notes='Gate snacks' where id=$1`, [i.id]);
  });
  it('hotel creates check-in and check-out; deleting removes both', async () => {
    const [a] = await as(U.editor, `insert into accommodations(event_id,name,check_in_local,check_out_local) values($1,'Inn','2027-03-12 15:00','2027-03-15 11:00') returning id`, [ev]);
    expect(await as(U.editor, 'select id from itinerary_items where accommodation_id=$1', [a.id])).toHaveLength(2);
    await as(U.editor, 'delete from accommodations where id=$1', [a.id]);
    expect(await as(U.editor, 'select id from itinerary_items where accommodation_id=$1', [a.id])).toHaveLength(0);
  });
  it('competition appears on the agenda and mirrors participants', async () => {
    const [s] = await as(U.editor, `insert into competition_sessions(event_id,name,session_date,check_in_time,start_time) values($1,'Meet','2027-03-13','07:30','09:00') returning id`, [ev]);
    const [p] = await as(U.editor, `insert into event_participants(event_id,display_name,is_child) values($1,'Kid',true) returning id`, [ev]);
    await as(U.editor, 'insert into competition_session_participants values($1,$2,$3)', [s.id, p.id, ev]);
    const [i] = await as(U.editor, 'select id,start_time from itinerary_items where competition_session_id=$1', [s.id]);
    expect(i.start_time).toBe('07:30:00');
    expect(await as(U.editor, 'select 1 from activity_participants where item_id=$1', [i.id])).toHaveLength(1);
  });
});

describe('collaboration', () => {
  it('version bumps on content change but not reorder (concurrent edit guard)', async () => {
    const [i] = await as(U.editor, `insert into itinerary_items(event_id,title) values($1,'Lunch') returning id,version`, [ev]);
    const [m] = await as(U.editor, 'update itinerary_items set position=5 where id=$1 returning version', [i.id]);
    expect(m.version).toBe(i.version);
    const a = await as(U.editor, `update itinerary_items set title='A' where id=$1 and version=$2 returning version`, [i.id, i.version]);
    const b = await as(U.owner, `update itinerary_items set title='B' where id=$1 and version=$2 returning version`, [i.id, i.version]);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(0); // second writer is detected, not silently applied
  });
  it('viewer can tick unassigned packing items but not rename them', async () => {
    const [l] = await as(U.editor, `insert into packing_lists(event_id,name) values($1,'L') returning id`, [ev]);
    const [p] = await as(U.editor, `insert into packing_items(event_id,list_id,name) values($1,$2,'Socks') returning id`, [ev, l.id]);
    const [u] = await as(U.viewer, 'update packing_items set is_packed=true where id=$1 returning packed_by', [p.id]);
    expect(u.packed_by).toBe(U.viewer);
    await expect(as(U.viewer, `update packing_items set name='z' where id=$1`, [p.id])).rejects.toThrow(/check items off/);
  });
  it('viewer can complete only their own task', async () => {
    const [mine] = await as(U.editor, `insert into tasks(event_id,title,assignee_id) values($1,'T',$2) returning id`, [ev, U.viewer]);
    const [other] = await as(U.editor, `insert into tasks(event_id,title) values($1,'O') returning id`, [ev]);
    const [d] = await as(U.viewer, `update tasks set status='done' where id=$1 returning completed_at`, [mine.id]);
    expect(d.completed_at).not.toBeNull();
    expect(await as(U.viewer, `update tasks set status='done' where id=$1 returning id`, [other.id])).toHaveLength(0);
    await expect(as(U.viewer, `update tasks set title='z' where id=$1`, [mine.id])).rejects.toThrow(/status/);
  });
  it('assigning a task notifies only the assignee; notifications are private', async () => {
    const before = (await as(U.viewer, 'select id from notifications')).length;
    await as(U.editor, `insert into tasks(event_id,title,assignee_id) values($1,'N',$2)`, [ev, U.viewer]);
    expect((await as(U.viewer, 'select id from notifications')).length).toBe(before + 1);
    const mine = await as(U.viewer, 'select user_id from notifications');
    expect(mine.every((r) => r.user_id === U.viewer)).toBe(true);
    await expect(as(U.editor, `insert into notifications(user_id,kind,title) values($1,'x','x')`, [U.viewer])).rejects.toThrow(/row-level security/);
  });
  it('attributes activity to the actor and clients cannot forge it', async () => {
    await as(U.editor, `insert into notes(event_id,title) values($1,'Hello')`, [ev]);
    const [l] = await as(U.viewer, `select actor_id from activity_log where entity_type='note' and summary='Hello'`);
    expect(l.actor_id).toBe(U.editor);
    await expect(as(U.editor, `insert into activity_log(event_id,entity_type,action) values($1,'x','created')`, [ev])).rejects.toThrow(/row-level security/);
  });
  it('cannot link across events', async () => {
    const [i] = await as(U.owner, `insert into itinerary_items(event_id,title) values($1,'P') returning id`, [priv]);
    await expect(as(U.owner, `insert into tasks(event_id,title,itinerary_item_id) values($1,'x',$2)`, [ev, i.id])).rejects.toThrow(/foreign key/);
  });
});

describe('storage policies', () => {
  it('limits document objects to event access', async () => {
    await c.query(`insert into storage.objects(bucket_id,name) values('event-files',$1)`, [`${priv}/secret.pdf`]);
    expect(await as(U.owner, 'select id from storage.objects where name=$1', [`${priv}/secret.pdf`])).toHaveLength(1);
    expect(await as(U.editor, 'select id from storage.objects where name=$1', [`${priv}/secret.pdf`])).toHaveLength(0);
    expect(await as(U.outsider, 'select id from storage.objects where name=$1', [`${priv}/secret.pdf`])).toHaveLength(0);
    await expect(as(U.viewer, `insert into storage.objects(bucket_id,name) values('event-files',$1)`, [`${ev}/x.pdf`])).rejects.toThrow(/row-level security/);
    await expect(as(U.editor, `insert into storage.objects(bucket_id,name) values('event-files','not-a-uuid/x.pdf')`)).rejects.toThrow(/row-level security/);
  });
  it('the document bucket is private', async () => {
    const r = await c.query(`select public from storage.buckets where id='event-files'`);
    expect(r.rows[0].public).toBe(false);
  });
});

describe("what's new", () => {
  it('groups additions into one notification per person, counts unseen, and clears on viewing', async () => {
    const e = await rpc1(U.owner, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'News trip', start_date: '2027-09-01', end_date: '2027-09-02', member_ids: [U.editor, U.viewer] })]);
    await as(U.viewer, 'select mark_event_seen($1)', [e]);
    await as(U.owner, 'select mark_event_seen($1)', [e]);
    const before = (await as(U.viewer, `select id from notifications where kind='new_activity' and event_id=$1`, [e])).length;
    await as(U.editor, `insert into itinerary_items(event_id,title) values($1,'Lunch')`, [e]);
    const [l] = await as(U.editor, `insert into packing_lists(event_id,name) values($1,'Bags') returning id`, [e]);
    await as(U.editor, `insert into packing_items(event_id,list_id,name) values($1,$2,'Socks'),($1,$2,'Hats')`, [e, l.id]);
    const n = await as(U.viewer, `select title, body, group_count, link, read_at from notifications where kind='new_activity' and event_id=$1 and read_at is null`, [e]);
    expect(n.length - 0).toBe(1);
    expect(n[0].group_count).toBe(4);
    expect(n[0].title).toBe('editor added to News trip');
    expect(n[0].body).toMatch(/^4 new items, including Packing: (Socks|Hats)$/);
    expect(n[0].link).toBe(`/events/${e}/updates`);
    expect(before).toBeGreaterThanOrEqual(0);
    // The person who made the changes is not notified, and sees nothing unseen.
    expect(await as(U.editor, `select 1 from notifications where kind='new_activity' and event_id=$1 and actor_id=$2`, [e, U.editor])).toHaveLength(0);
    const [u] = await as(U.viewer, 'select unseen from unseen_activity() where event_id=$1', [e]);
    expect(u.unseen).toBe(4);
    // Checkmarks are not news.
    await as(U.editor, `update packing_items set is_packed=true where event_id=$1`, [e]);
    expect((await as(U.viewer, 'select unseen from unseen_activity() where event_id=$1', [e]))[0].unseen).toBe(4);
    await as(U.viewer, 'select mark_event_seen($1)', [e]);
    expect(await as(U.viewer, 'select unseen from unseen_activity() where event_id=$1', [e])).toHaveLength(0);
    expect(await as(U.viewer, `select 1 from notifications where kind='new_activity' and event_id=$1 and read_at is null`, [e])).toHaveLength(0);
    // Outsiders can't mark or count events they can't see.
    await expect(as(U.outsider, 'select mark_event_seen($1)', [e])).rejects.toThrow(/access/);
    expect(await as(U.outsider, 'select * from unseen_activity() where event_id=$1', [e])).toHaveLength(0);
    await expect(as(U.outsider, 'select notify_activity()')).rejects.toThrow();
  });
  it('respects the preference and does not double-notify assignees', async () => {
    const e = await rpc1(U.owner, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'Pref trip', start_date: '2027-09-05', end_date: '2027-09-05', member_ids: [U.editor, U.viewer] })]);
    await as(U.viewer, 'select mark_event_seen($1)', [e]);
    await as(U.owner, 'select mark_event_seen($1)', [e]);
    const unread = `select 1 from notifications where kind='new_activity' and event_id=$1 and read_at is null`;
    await as(U.viewer, `update profiles set notification_prefs = notification_prefs || '{"new_activity": false}' where id=$1`, [U.viewer]);
    await as(U.editor, `insert into notes(event_id,title) values($1,'Gate code')`, [e]);
    expect(await as(U.viewer, unread, [e])).toHaveLength(0);
    await as(U.viewer, `update profiles set notification_prefs = notification_prefs || '{"new_activity": true}' where id=$1`, [U.viewer]);
    await as(U.editor, `insert into tasks(event_id,title,assignee_id) values($1,'Book car',$2)`, [e, U.viewer]);
    expect(await as(U.viewer, unread, [e])).toHaveLength(0);
    expect(await as(U.viewer, `select 1 from notifications where kind='task_assigned' and event_id=$1`, [e])).toHaveLength(1);
    expect((await as(U.owner, `select group_count from notifications where kind='new_activity' and event_id=$1 and read_at is null`, [e]))[0].group_count).toBe(2);
  });
});

describe('event chat', () => {
  it('lets everyone on the event read and post, and notifies only valid mentions', async () => {
    const e = await rpc1(U.owner, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'Chat trip', start_date: '2027-10-01', end_date: '2027-10-02', member_ids: [U.editor, U.viewer] })]);
    const people = await as(U.viewer, 'select user_id from chat_members($1)', [e]);
    expect(people.map((p) => p.user_id)).toEqual(expect.arrayContaining([U.owner, U.editor, U.viewer]));
    expect(people.map((p) => p.user_id)).not.toContain(U.outsider);
    // Viewers can post; mentions of outsiders and of yourself are dropped.
    const [m] = await as(U.viewer, `insert into event_messages(event_id, body, mentions) values($1, $2, $3) returning id, mentions, created_by`,
      [e, '  @editor can you grab snacks?  ', [U.editor, U.outsider, U.viewer]]);
    expect(m.mentions).toEqual([U.editor]);
    expect(m.created_by).toBe(U.viewer);
    const [n] = await as(U.editor, `select title, body, link from notifications where kind='mention' and event_id=$1`, [e]);
    expect(n.title).toBe('viewer mentioned you in Chat trip');
    expect(n.body).toBe('@editor can you grab snacks?');
    expect(n.link).toBe(`/events/${e}/chat`);
    expect(await as(U.owner, `select 1 from notifications where kind='mention' and event_id=$1`, [e])).toHaveLength(0);
    expect(await as(U.outsider, `select 1 from notifications where kind='mention'`)).toHaveLength(0);
    // Everyone on the event sees it; outsiders can't read or post.
    expect(await as(U.owner, 'select id from event_messages where event_id=$1', [e])).toHaveLength(1);
    expect(await as(U.outsider, 'select id from event_messages where event_id=$1', [e])).toHaveLength(0);
    await expect(as(U.outsider, `insert into event_messages(event_id, body) values($1,'hi')`, [e])).rejects.toThrow(/row-level security/);
    await expect(as(U.editor, `insert into event_messages(event_id, body, created_by) values($1,'spoof',$2)`, [e, U.owner])).rejects.toThrow(/row-level security/);
    await expect(as(U.outsider, 'select * from chat_members($1)', [e])).rejects.toThrow(/access/);
    // Unread counts, with a flag when you were mentioned; opening the chat clears both.
    const [u] = await as(U.editor, 'select unread, mentioned from unread_chat() where event_id=$1', [e]);
    expect(u).toEqual({ unread: 1, mentioned: true });
    expect((await as(U.owner, 'select mentioned from unread_chat() where event_id=$1', [e]))[0].mentioned).toBe(false);
    expect(await as(U.viewer, 'select 1 from unread_chat() where event_id=$1', [e])).toHaveLength(0);
    await as(U.editor, 'select mark_chat_seen($1)', [e]);
    expect(await as(U.editor, 'select 1 from unread_chat() where event_id=$1', [e])).toHaveLength(0);
    expect(await as(U.editor, `select 1 from notifications where kind='mention' and event_id=$1 and read_at is null`, [e])).toHaveLength(0);
    // Chat doesn't flood What's New.
    expect(await as(U.editor, `select 1 from activity_log where event_id=$1 and entity_type not in ('event','participant','member','packing','task')`, [e])).toHaveLength(0);
    // Only the author can delete, and a deleted message keeps no text.
    expect(await as(U.editor, 'update event_messages set deleted_at=now() where id=$1 returning id', [m.id])).toHaveLength(0);
    await expect(as(U.viewer, `update event_messages set body='edited' where id=$1`, [m.id])).rejects.toThrow(/deleted by the person/);
    const [d] = await as(U.viewer, 'update event_messages set deleted_at=now() where id=$1 returning body, mentions, deleted_at', [m.id]);
    expect(d.body).toBe(''); expect(d.mentions).toEqual([]); expect(d.deleted_at).not.toBeNull();
  });
  it('respects the mentions preference', async () => {
    const e = await rpc1(U.owner, `select create_event($1::jsonb)`, [JSON.stringify({ workspace_id: ws, title: 'Quiet trip', start_date: '2027-10-05', end_date: '2027-10-05', member_ids: [U.editor] })]);
    await as(U.editor, `update profiles set notification_prefs = notification_prefs || '{"mentions": false}' where id=$1`, [U.editor]);
    await as(U.owner, `insert into event_messages(event_id, body, mentions) values($1,'@editor hi',$2)`, [e, [U.editor]]);
    expect(await as(U.editor, `select 1 from notifications where kind='mention' and event_id=$1`, [e])).toHaveLength(0);
    expect((await as(U.editor, 'select mentioned from unread_chat() where event_id=$1', [e]))[0].mentioned).toBe(true);
    await as(U.editor, `update profiles set notification_prefs = notification_prefs || '{"mentions": true}' where id=$1`, [U.editor]);
  });
});

describe('lists', () => {
  it('editors manage, viewers only check off, outsiders see nothing, duplicates reset', async () => {
    const [l] = await as(U.editor, `insert into event_lists(event_id,name) values($1,'Grocery') returning id`, [ev]);
    const [i] = await as(U.editor, `insert into event_list_items(event_id,list_id,name) values($1,$2,'Milk') returning id`, [ev, l.id]);
    await expect(as(U.viewer, `insert into event_list_items(event_id,list_id,name) values($1,$2,'X')`, [ev, l.id])).rejects.toThrow(/row-level security/);
    const [d] = await as(U.viewer, 'update event_list_items set is_done=true where id=$1 returning done_by', [i.id]);
    expect(d.done_by).toBe(U.viewer);
    await expect(as(U.viewer, `update event_list_items set name='z' where id=$1`, [i.id])).rejects.toThrow(/check items off/);
    expect(await as(U.outsider, 'select id from event_lists')).toHaveLength(0);
    const nw = await rpc1(U.owner, `select duplicate_event($1,'Copy','2028-01-01')`, [ev]);
    const items = await as(U.owner, `select is_done from event_list_items where event_id=$1`, [nw]);
    expect(items).toHaveLength(1); expect(items[0].is_done).toBe(false);
  });
});

describe('admin dashboard', () => {
  it('is limited to platform admins and exposes only totals', async () => {
    await expect(as(U.owner, 'select admin_stats()')).rejects.toThrow(/permission/);
    await expect(as(U.owner, 'select * from platform_admins')).rejects.toThrow(/permission denied/);
    await expect(as(U.owner, `insert into platform_admins values ($1)`, [U.owner])).rejects.toThrow(/permission denied/);
    await expect(as(null, 'select admin_stats()')).rejects.toThrow(/permission denied/);
    const a = await mk('admin');
    await c.query('insert into platform_admins(user_id) values ($1)', [a]);
    const [r] = await as(a, 'select admin_stats() s');
    expect(r.s.users).toBeGreaterThan(4);
    expect(r.s.families_list.length).toBeGreaterThan(0);
    expect(Object.keys(r.s.families_list[0]).sort()).toEqual(['created_at', 'events', 'guests', 'id', 'last_activity', 'members', 'name']);
    expect(r.s.signups_by_week).toHaveLength(8);
    expect(await as(a, 'select id from events')).toHaveLength(0);
  });
});

describe('RPCs', () => {
  it('internal sync functions are not callable by clients', async () => {
    await expect(as(U.outsider, 'select sync_travel_item(t) from travel_segments t')).rejects.toThrow(/permission denied/);
    await expect(as(U.outsider, `select notify_event($1,'x','comments','x','x','x')`, [ev])).rejects.toThrow(/permission denied/);
  });
  it('search respects permissions', async () => {
    await as(U.owner, `insert into itinerary_items(event_id,title) values($1,'Zebra surprise')`, [priv]);
    expect(await as(U.owner, `select * from search_all('zebra')`)).toHaveLength(1);
    expect(await as(U.editor, `select * from search_all('zebra')`)).toHaveLength(0);
  });
  it('sample event builds the full module set and links it to the agenda', async () => {
    const e = await rpc1(U.owner, `select create_sample_event($1,'2027-06-10')`, [ws]);
    const count = async (t: string, w = '') => (await as(U.owner, `select 1 from ${t} where event_id=$1 ${w}`, [e])).length;
    expect(await count('event_days')).toBe(4);
    expect(await count('event_participants')).toBe(5);
    expect(await count('itinerary_items', "and source_type='competition'")).toBe(3);
    expect(await count('itinerary_items', "and source_type='accommodation'")).toBe(2);
    expect(await count('itinerary_items', "and source_type='travel'")).toBe(3);
    expect(await count('itinerary_items', 'and event_day_id is null')).toBe(2);
  });
  it('duplicate shifts dates, resets packing, omits bookings', async () => {
    const e = await rpc1(U.owner, `select create_sample_event($1,'2027-07-10')`, [ws]);
    await as(U.owner, 'update packing_items set is_packed=true where event_id=$1', [e]);
    const nw = await rpc1(U.owner, `select duplicate_event($1,'Again','2028-07-10')`, [e]);
    expect(await as(U.owner, 'select id from travel_segments where event_id=$1', [nw])).toHaveLength(0);
    expect(await as(U.owner, 'select id from packing_items where event_id=$1 and is_packed', [nw])).toHaveLength(0);
    const d = await as(U.owner, `select i.id from itinerary_items i join event_days d on d.id=i.event_day_id where i.event_id=$1 and d.day_date='2028-07-11'`, [nw]);
    expect(d.length).toBeGreaterThan(0);
  });
  it('move rejects changing the day of a linked item', async () => {
    const [i] = await as(U.editor, 'select id,event_id from itinerary_items where event_id=$1 and travel_segment_id is not null limit 1', [ev]);
    const [d] = await as(U.editor, 'select id from event_days where event_id=$1 and day_date=$2', [ev, '2027-03-15']);
    await expect(as(U.editor, 'select move_itinerary_item($1,$2,$3)', [i.id, d.id, [i.id]])).rejects.toThrow(/linked/);
  });
});
