import { expect, test } from '@playwright/test';
import { asUser, db, familyWithSample, makeUser, shot, signIn, today } from './helpers';

test('new user: onboarding, wizard, itinerary, travel link, packing', async ({ page, context }) => {
  const u = await makeUser('Maria Lopez'); await signIn(context, u);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up your family space' })).toBeVisible();
  await page.getByLabel('Family name').fill('The Lopez family');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Plan your first event' })).toBeVisible();
  await page.getByRole('link', { name: 'Create event' }).first().click();
  await shot(page, 'wizard-1');
  await page.getByRole('button', { name: /^Vacation/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Give your event a name')).toBeVisible();
  await page.getByLabel('Event name').fill('Beach week');
  await page.getByLabel('Start date').fill('2027-03-12'); await page.getByLabel('End date').fill('2027-03-15');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel(/without an account/).fill('Avery, Rowan');
  await page.getByRole('button', { name: 'Create event' }).click();
  await expect(page.getByRole('heading', { name: 'Beach week', level: 2 })).toBeVisible();
  await shot(page, 'overview-new');
  const ev = page.url().split('/').pop()!;
  expect((await db.query('select 1 from event_days where event_id=$1', [ev])).rowCount).toBe(4);

  await page.goto(`/events/${ev}/agenda`);
  await page.getByRole('button', { name: 'Add activity' }).click();
  await page.getByLabel('Title').fill('Lunch at the pier');
  await page.getByLabel('Start').fill('12:30');
  await page.getByRole('button', { name: 'Add activity' }).last().click();
  await expect(page.getByRole('button', { name: /Lunch at the pier/ })).toBeVisible();
  expect((await db.query(`select start_time::text t from itinerary_items where event_id=$1`, [ev])).rows[0].t).toBe('12:30:00');

  await page.goto(`/events/${ev}/travel`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Airline').fill('Delta');
  await page.getByLabel('Flight number').fill('123');
  await page.getByLabel('From').fill('ATL'); await page.getByLabel('To', { exact: true }).fill('MCO');
  await page.getByLabel('Departs (local time)').fill('2027-03-12T08:30');
  await page.getByRole('button', { name: 'Add travel' }).click();
  await expect(page.getByText('ATL to MCO')).toBeVisible();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Departs (local time)').fill('2027-03-12T09:45');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Fri, Mar 12, 9:45 AM')).toBeVisible();
  await page.goto(`/events/${ev}/agenda`);
  await expect(page.getByRole('button', { name: /Flight Delta 123: ATL → MCO/ })).toHaveCount(1);
  await expect(page.getByText('9:45').first()).toBeVisible();
  await shot(page, 'agenda-timeline');

  await page.goto(`/events/${ev}/packing`);
  await page.getByRole('button', { name: 'Add items' }).click();
  await page.getByLabel('One item per line').fill('Beach towels\nSocks x3\nGoggles');
  await page.getByRole('button', { name: 'Add 3 items' }).click();
  await expect(page.getByRole('checkbox', { name: 'Goggles' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Goggles' }).click();
  await expect.poll(async () => (await db.query(`select is_packed from packing_items where event_id=$1 and name='Goggles'`, [ev])).rows[0].is_packed).toBe(true);
  await shot(page, 'packing');
});

test('Go Mode, linked edit path, offline packing queue', async ({ page, context }) => {
  const { u, ev } = await familyWithSample(); await signIn(context, u);
  await page.goto(`/events/${ev}`);
  await expect(page.getByText("It's happening today")).toBeVisible();
  await shot(page, 'overview-active');
  await page.getByRole('tab', { name: 'Go' }).click();
  await expect(page).toHaveURL(/today$/);
  await expect(page.getByRole('heading', { name: 'Schedule' })).toBeVisible();
  await shot(page, 'today');
  await page.getByRole('button', { name: /Check in: Palm Court/ }).first().click();
  await expect(page.getByText('From stay')).toBeVisible();
  await shot(page, 'item-sheet');
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('link', { name: 'Passes', exact: true }).click();
  await expect(page.getByText('HTL-00000')).toBeVisible();
  await shot(page, 'passes');

  // Offline
  await page.goto(`/events/${ev}/packing`);
  await expect(page.getByRole('checkbox', { name: 'Sunscreen' })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 15000 }).catch(() => page.reload());
  await page.waitForTimeout(800);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Sunscreen' })).toBeVisible({ timeout: 15000 });
  await page.getByRole('checkbox', { name: 'Sunscreen' }).click();
  await expect(page.getByText(/change waiting/)).toBeVisible();
  await shot(page, 'offline');
  expect((await db.query(`select is_packed from packing_items where event_id=$1 and name='Sunscreen'`, [ev])).rows[0].is_packed).toBe(false);
  // Survives a reload while offline
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Sunscreen' })).toHaveAttribute('aria-checked', 'true', { timeout: 15000 });
  await context.setOffline(false);
  await expect.poll(async () => (await db.query(`select is_packed from packing_items where event_id=$1 and name='Sunscreen'`, [ev])).rows[0].is_packed, { timeout: 15000 }).toBe(true);
  // Nothing private is in plain browser storage
  const leak = await page.evaluate(() => Object.keys(localStorage).filter((k) => localStorage[k].includes('HTL-00000')));
  expect(leak).toEqual([]);
});

test('invitation, viewer limits, conflict, documents, sign out wipes cache', async ({ page, context, browser }) => {
  const { u, ws, ev } = await familyWithSample(); await signIn(context, u);
  // Conflict: someone else saves after the form opened.
  await page.goto(`/events/${ev}/notes`);
  await page.getByRole('button', { name: /Arena tips/ }).click();
  await page.getByLabel('Note', { exact: true }).fill('Mine');
  await db.query(`update notes set body='Theirs' where event_id=$1 and title='Arena tips'`, [ev]);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Someone else just changed this')).toBeVisible();
  await shot(page, 'conflict');
  await page.getByRole('button', { name: 'Keep theirs' }).click();
  expect((await db.query(`select body from notes where event_id=$1 and title='Arena tips'`, [ev])).rows[0].body).toBe('Theirs');
  await page.reload();

  // Document upload with signed URL
  await page.goto(`/events/${ev}/documents`);
  await page.getByTestId('file-input').setInputFiles({ name: 'ticket.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await expect(page.getByLabel('Document name')).toHaveValue('ticket');
  await page.getByLabel('Document name').fill('');
  await page.getByRole('button', { name: 'Add document' }).click();
  await expect(page.getByText('Give each document a name.')).toBeVisible();
  await page.getByLabel('Document name').fill('Park tickets');
  await shot(page, 'doc-name');
  await page.getByRole('button', { name: 'Add document' }).click();
  await expect(page.getByRole('button', { name: /^Park tickets/ })).toBeVisible();
  await page.getByRole('button', { name: 'Rename Park tickets' }).click();
  await page.getByLabel('Document name').fill('Saturday park tickets');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('button', { name: /^Saturday park tickets/ })).toBeVisible();
  expect((await db.query(`select 1 from documents where event_id=$1 and name='Saturday park tickets'`, [ev])).rowCount).toBe(1);
  // Attaching from inside an activity sheet keeps the sheet open and names the file.
  await page.goto(`/events/${ev}/agenda`);
  await page.getByRole('tab', { name: 'Compact' }).click().catch(() => {});
  await page.getByRole('button', { name: /Team pizza dinner/ }).click();
  await expect(page.getByRole('button', { name: 'Attach' })).toBeVisible();
  await page.getByTestId('file-input').first().setInputFiles({ name: 'menu.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 menu') });
  await page.getByLabel('Document name').fill('Pizza menu');
  await page.getByRole('button', { name: 'Add document' }).click();
  await expect(page.getByRole('button', { name: /^Pizza menu/ })).toBeVisible();
  expect((await db.query(`select itinerary_item_id from documents where event_id=$1 and name='Pizza menu'`, [ev])).rows[0].itinerary_item_id).not.toBeNull();
  await shot(page, 'documents');

  // Invite a viewer
  await page.goto(`/events/${ev}/participants`);
  await page.getByRole('button', { name: 'Invite' }).click();
  await page.getByLabel('Their email').fill('grandma@example.test');
  await page.getByLabel('What can they do?').selectOption('viewer');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByLabel('Invitation link').inputValue();
  await shot(page, 'invite');
  const v = await makeUser('Grandma Jo');
  const vc = await browser.newContext({ viewport: { width: 390, height: 844 } }); await signIn(vc, v);
  const vp = await vc.newPage();
  await vp.goto(link.replace(/^https?:\/\/[^/]+/, 'http://localhost:4173'));
  await vp.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(vp.getByRole('heading', { name: /Orlando/, level: 2 })).toBeVisible();
  await expect(vp.getByRole('button', { name: 'Quick add' })).toHaveCount(0);
  await vp.goto(`http://localhost:4173/events/${ev}/packing`);
  await vp.getByRole('checkbox', { name: 'Snacks' }).click();
  await expect.poll(async () => (await db.query(`select is_packed from packing_items where event_id=$1 and name='Snacks'`, [ev])).rows[0].is_packed).toBe(true);
  expect((await asUser(v.id, `select workspace_role($1) r`, [ws]))[0].r).toBe('guest');

  // Sign out wipes the encrypted store
  await vp.goto('http://localhost:4173/profile');
  await vp.getByRole('button', { name: 'Sign out' }).click();
  await expect(vp.getByRole('button', { name: 'Create an account' })).toBeVisible();
  const left = await vp.evaluate(() => new Promise<number>((ok) => { const r = indexedDB.open('compandra-secure', 1); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').count(); q.onsuccess = () => ok(q.result); }; }));
  expect(left).toBe(0);
  await expect(vp.getByRole('img', { name: 'Merch Labs' })).toBeVisible();
  await expect(vp.getByRole('heading', { name: 'compandra.' })).toBeVisible();
  await shot(vp, 'login'); await vc.close();
});

test('set a password in Profile, sign out, sign back in with it', async ({ browser }) => {
  const { u } = await familyWithSample('Pat');
  const a = await browser.newContext({ viewport: { width: 390, height: 844 } }); await signIn(a, u);
  const p = await a.newPage();
  await p.goto('http://localhost:4173/profile');
  await p.getByLabel('New password', { exact: true }).fill('short');
  await p.getByLabel('Confirm new password').fill('short');
  await p.getByRole('button', { name: 'Save password' }).click();
  await expect(p.getByText('Use at least 8 characters')).toBeVisible();
  await p.getByLabel('New password', { exact: true }).fill('a-long-password');
  await p.getByLabel('Confirm new password').fill('a-long-password');
  await p.getByRole('button', { name: 'Save password' }).click();
  await expect(p.getByText('Password saved')).toBeVisible();
  await a.close();
  const b = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const l = await b.newPage();
  await l.goto('http://localhost:4173/login');
  await l.getByLabel('Email').fill(u.email);
  await l.getByLabel('Password').fill('wrong-password');
  await l.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(l.getByText('do not match')).toBeVisible();
  await shot(l, 'login-password');
  await l.getByLabel('Password').fill('a-long-password');
  await l.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(l.getByRole('heading', { name: /Hi, Pat/ })).toBeVisible();
  await l.goto('http://localhost:4173/login');
  await b.close();
});

test('two families: create, filter, choose family, invited guest can start their own', async ({ page, context }) => {
  const { u, ws, ev } = await familyWithSample('Sam'); await signIn(context, u);
  await page.goto('/profile');
  await page.getByLabel('Create a new family').fill('The Second family');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Family created')).toBeVisible();
  await shot(page, 'families');
  await page.goto('/');
  await page.getByRole('button', { name: 'The Second family' }).click();
  await expect(page.getByRole('heading', { name: 'Plan your first event' })).toBeVisible();
  await page.getByRole('button', { name: 'All families' }).click();
  await expect(page.getByRole('heading', { name: /Orlando/ })).toBeVisible();
  await shot(page, 'home-families');
  await page.goto('/events/new');
  await page.getByRole('button', { name: /^Custom/ }).click();
  await page.getByLabel('Event name').fill('Family Two Trip');
  await page.getByLabel('Start date').fill('2027-08-01'); await page.getByLabel('End date').fill('2027-08-02');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Which family is this for?').selectOption({ label: 'Test family' });
  await page.getByRole('button', { name: 'Create event' }).click();
  await expect(page.getByRole('heading', { name: 'Family Two Trip', level: 2 })).toBeVisible();
  expect((await db.query(`select workspace_id from events where title='Family Two Trip' and workspace_id=$1`, [ws])).rowCount).toBe(1);

  const g = await makeUser('Gia');
  const token = (await asUser(u.id, `select create_invitation($1,'g@example.test','viewer',$2) t`, [ws, ev]))[0].t;
  await asUser(g.id, 'select accept_invitation($1)', [token]);
  const gc = await context.browser()!.newContext({ viewport: { width: 390, height: 844 } }); await signIn(gc, g);
  const gp = await gc.newPage();
  await gp.goto('http://localhost:4173/events/new');
  await expect(gp.getByRole('heading', { name: 'Create a family first' })).toBeVisible();
  await gp.goto('http://localhost:4173/profile');
  await gp.getByLabel('Create a new family').fill('Gia family');
  await gp.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(gp.getByText('Family created')).toBeVisible();
  await gp.goto('http://localhost:4173/events/new');
  await expect(gp.getByRole('heading', { name: 'What are you planning?' })).toBeVisible();
  await gp.goto('http://localhost:4173/');
  await expect(gp.getByRole('heading', { name: /Orlando/ })).toBeVisible();
  await gc.close();
});

test('lists: presets, custom list, add, check off, available from More', async ({ page, context }) => {
  const { u, ev } = await familyWithSample('Lee'); await signIn(context, u);
  await page.goto(`/events/${ev}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Lists', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No lists yet' })).toBeVisible();
  await page.getByRole('button', { name: 'Create a list' }).click();
  await shot(page, 'list-new');
  await page.getByRole('button', { name: 'Grocery' }).click();
  await page.getByLabel('Add to Grocery').fill('Milk'); await page.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByRole('checkbox', { name: 'Milk' })).toBeVisible();
  await page.getByLabel('Add to Grocery').fill('Eggs'); await page.keyboard.press('Enter');
  await expect(page.getByRole('checkbox', { name: 'Eggs' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Milk' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible();
  await expect.poll(async () => (await db.query(`select is_done from event_list_items where event_id=$1 and name='Milk'`, [ev])).rows[0].is_done).toBe(true);
  await shot(page, 'lists');
  await page.getByRole('button', { name: 'New list' }).click();
  await expect(page.getByRole('button', { name: 'Grocery' })).toHaveCount(0);
  await page.getByLabel('Or create your own').fill('Beach ideas');
  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.getByRole('tab', { name: /Beach ideas/ })).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(page.getByRole('tab', { name: /Grocery 1\/2/ })).toBeVisible();
});

test('travel form adapts to the selected type and saves to the agenda', async ({ page, context }) => {
  const { u, ev } = await familyWithSample('Ty'); await signIn(context, u);
  await page.goto(`/events/${ev}/travel`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByLabel('Gate')).toBeVisible();
  await page.getByLabel('Airline').fill('Delta');
  await page.getByLabel('Type').selectOption('rental_car');
  await expect(page.getByLabel('Rental company')).toBeVisible();
  await expect(page.getByLabel('Gate')).toHaveCount(0);
  await expect(page.getByLabel('Leg')).toHaveCount(0);
  await page.getByLabel('Rental company').fill('Enterprise');
  await page.getByLabel('Vehicle').fill('Midsize SUV');
  await page.getByLabel('Pickup location').fill('MCO Airport');
  await page.getByLabel('Return location').fill('MCO Airport');
  await page.getByLabel('Pickup time').fill(`${today()}T10:00`);
  await page.getByLabel('Reservation number').fill('RES-9');
  await shot(page, 'travel-rental');
  await page.getByRole('button', { name: 'Add travel' }).click();
  await expect(page.getByText('MCO Airport to MCO Airport')).toBeVisible();
  await expect(page.getByText('Midsize SUV')).toBeVisible();
  const row = (await db.query(`select seats, pickup_location, flight_number from travel_segments where event_id=$1 and carrier='Enterprise'`, [ev])).rows[0];
  expect(row).toEqual({ seats: 'Midsize SUV', pickup_location: 'MCO Airport', flight_number: null });
  expect((await db.query(`select title from itinerary_items where event_id=$1 and title like 'Rental car Enterprise%'`, [ev])).rowCount).toBe(1);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Type').selectOption('train');
  await expect(page.getByLabel('Platform')).toBeVisible();
  await page.getByLabel('Type').selectOption('personal_vehicle');
  await expect(page.getByLabel('Who is riding')).toHaveCount(0);
  await expect(page.getByText('Who is riding')).toBeVisible();
  await expect(page.getByLabel('Confirmation number')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add travel' }).click();
  await expect(page.getByText('Choose a date and time').or(page.getByText('Added to the agenda'))).toBeVisible();
});

test("what's new: badge, bell, feed, notification, and clearing after viewing", async ({ page, context, browser }) => {
  const { u, ws, ev } = await familyWithSample('Owen');
  const m = await makeUser('Mara');
  const t = (await asUser(u.id, `select create_invitation($1,'m@example.test','editor') t`, [ws]))[0].t;
  await asUser(m.id, 'select accept_invitation($1)', [t]);
  await asUser(m.id, 'select mark_event_seen($1)', [ev]);
  await signIn(context, m);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Hi, Mara/ })).toBeVisible();
  await expect(page.getByLabel(/new update/)).toHaveCount(0);
  // Owen adds things while Mara isn't looking.
  await asUser(u.id, `insert into itinerary_items(event_id,title) values($1,'Sunset cruise')`, [ev]);
  const [l] = await asUser(u.id, `select id from packing_lists where event_id=$1 limit 1`, [ev]);
  await asUser(u.id, `insert into packing_items(event_id,list_id,name) values($1,$2,'Rain jackets'),($1,$2,'Ponchos')`, [ev, l.id]);
  await page.reload();
  await expect(page.getByLabel('3 new updates')).toBeVisible();
  await shot(page, 'home-badge');
  await page.getByRole('link', { name: /Orlando/ }).first().click();
  await expect(page.getByRole('link', { name: "What's new, 3 unseen" })).toBeVisible();
  await expect(page.getByText('3 updates since you last looked')).toBeVisible();
  await page.getByRole('link', { name: "What's new, 3 unseen" }).click();
  await expect(page.getByRole('heading', { name: "What's New" })).toBeVisible();
  await expect(page.getByText('added 2 packing items')).toBeVisible();
  await expect(page.getByText(/Ponchos, Rain jackets|Rain jackets, Ponchos/)).toBeVisible();
  await expect(page.getByText('added an activity')).toBeVisible();
  await expect(page.getByText('New', { exact: true }).first()).toBeVisible();
  await shot(page, 'whats-new');
  await expect(page.getByRole('link', { name: "What's new", exact: true })).toBeVisible();
  // The notification was grouped into one and is now read.
  const n = (await db.query(`select title, group_count, read_at from notifications where user_id=$1 and kind='new_activity' and event_id=$2 order by created_at desc limit 1`, [m.id, ev])).rows[0];
  expect(n.title).toBe('Owen added to Orlando Competition Weekend (Sample)');
  expect(n.group_count).toBe(3);
  expect(n.read_at).not.toBeNull();
  await page.goto('/');
  await expect(page.getByLabel(/new update/)).toHaveCount(0);
  // Tapping the item leads to the right section.
  await page.goto(`/events/${ev}/updates`);
  await page.getByText('added 2 packing items').click();
  await expect(page).toHaveURL(/\/packing$/);
});

test('chat: @mention picker, notification, badge, and everyone sees the message', async ({ page, context, browser }) => {
  const { u, ws, ev } = await familyWithSample('Owen');
  const m = await makeUser('Mara Lee');
  const t = (await asUser(u.id, `select create_invitation($1,'m@example.test','editor') t`, [ws]))[0].t;
  await asUser(m.id, 'select accept_invitation($1)', [t]);
  await signIn(context, m);
  await page.goto(`/events/${ev}`);
  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Start the conversation' })).toBeVisible();
  await page.getByLabel('Message', { exact: true }).fill('Hi everyone');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('button', { name: 'Hi everyone' })).toBeVisible();
  await page.getByLabel('Message', { exact: true }).pressSequentially('@Ow');
  await expect(page.getByRole('listbox', { name: 'People to mention' })).toBeVisible();
  await shot(page, 'chat-mention');
  await page.getByRole('option').getByRole('button', { name: 'Owen' }).click();
  await page.getByLabel('Message', { exact: true }).pressSequentially('can you grab the tickets?');
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('@Owen can you grab the tickets?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('@Owen')).toBeVisible();
  await expect.poll(async () => (await db.query(`select mentions::text[] m from event_messages where event_id=$1 and body like '@Owen%'`, [ev])).rows[0]?.m).toEqual([u.id]);
  await expect.poll(async () => (await db.query(`select 1 from notifications where user_id=$1 and kind='mention'`, [u.id])).rowCount).toBe(1);
  const n = (await db.query(`select title, link, read_at from notifications where user_id=$1 and kind='mention'`, [u.id])).rows[0];
  expect(n.title).toBe('Mara Lee mentioned you in Orlando Competition Weekend (Sample)');
  expect(n.read_at).toBeNull();

  // Owen sees the mention badge, opens the chat, and it clears.
  const oc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); await signIn(oc, u);
  const op = await oc.newPage();
  await op.goto('http://localhost:4173/');
  await expect(op.getByLabel('2 unread messages, you were mentioned')).toBeVisible();
  await op.goto(`http://localhost:4173/events/${ev}`);
  await expect(op.getByRole('link', { name: 'Chat, 2 unread, you were mentioned' })).toBeVisible();
  await op.getByRole('link', { name: 'Chat, 2 unread, you were mentioned' }).click();
  await expect(op.getByRole('button', { name: '@Owen can you grab the tickets?' })).toBeVisible();
  await expect(op.getByText('Mara Lee,').first()).toBeVisible();
  await shot(op, 'chat-owen');
  await expect(op.getByRole('link', { name: 'Chat', exact: true })).toBeVisible();
  await expect.poll(async () => (await db.query(`select read_at from notifications where user_id=$1 and kind='mention'`, [u.id])).rows[0].read_at).not.toBeNull();
  // Owen replies; only Mara's own message can be deleted by her.
  await op.getByLabel('Message', { exact: true }).fill('On it!');
  await op.getByRole('button', { name: 'Send' }).click();
  await expect(op.getByRole('button', { name: 'On it!' })).toBeVisible();
  await expect(op.getByRole('button', { name: 'Hi everyone' })).toBeDisabled();
  await op.getByRole('button', { name: 'On it!' }).click();
  await op.getByRole('button', { name: 'Delete' }).click();
  await op.getByRole('button', { name: 'Delete', exact: true }).last().click();
  await expect(op.getByText('Message deleted')).toBeVisible();
  await oc.close();
});
