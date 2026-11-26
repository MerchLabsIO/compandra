import { expect, test } from '@playwright/test';
import { db, familyWithSample, shot, signIn } from './helpers';

test('desktop board drags, side panel, search', async ({ page, context }) => {
  const { u, ev } = await familyWithSample(); await signIn(context, u);
  await page.goto('/'); await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible(); await page.waitForTimeout(400); await shot(page, 'desktop-home');
  await page.goto(`/events/${ev}`); await page.waitForTimeout(400); await shot(page, 'desktop-overview');
  await page.goto(`/events/${ev}/agenda`);
  const card = page.getByRole('button', { name: /Mini-golf/ });
  await expect(card).toBeVisible();
  const grip = card.locator('xpath=preceding-sibling::button');
  const firstCol = page.getByRole('region', { name: /Sun|Mon|Tue|Wed|Thu|Fri|Sat/ }).nth(3);
  await grip.scrollIntoViewIfNeeded();
  const g = (await grip.boundingBox());
  const t = (await firstCol.boundingBox());
  if (g && t) { await page.mouse.move(g.x + 8, g.y + 8); await page.mouse.down(); await page.mouse.move(g.x - 20, g.y + 8, { steps: 4 }); await page.mouse.move(Math.max(t.x + 100, 300), t.y + 150, { steps: 12 }); await page.waitForTimeout(150); await page.mouse.up(); }
  await expect.poll(async () => (await db.query(`select event_day_id from itinerary_items where event_id=$1 and title='Mini-golf'`, [ev])).rows[0].event_day_id, { timeout: 8000 }).not.toBeNull();
  await page.getByRole('button', { name: /Team pizza dinner/ }).click();
  await expect(page.getByRole('heading', { name: 'Team pizza dinner' })).toBeVisible();
  await page.waitForTimeout(500); await shot(page, 'desktop-agenda');
  await page.goto(`/search?event=${ev}`);
  await page.getByLabel('Search').fill('HTL-00');
  await expect(page.getByText('Palm Court Hotel (fictional)')).toBeVisible();
});

test('public pages load without signing in, including through the service worker', async ({ page }) => {
  await page.goto('/privacy.html');
  await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
  await page.goto('/about.html');
  await expect(page.getByRole('link', { name: 'Privacy policy' })).toBeVisible();
  await page.goto('/login');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, { timeout: 15000 }).catch(() => page.reload());
  await page.goto('/privacy.html');
  await expect(page.getByRole('heading', { name: 'Google user data' })).toBeVisible();
  await page.getByText('Effective November').waitFor();
  await page.screenshot({ path: 'tests/e2e/shots/privacy.png' });
  await page.goto('/about.html'); await page.waitForTimeout(300); await page.screenshot({ path: 'tests/e2e/shots/about.png' });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'compandra.' })).toBeVisible();
});

test('admin dashboard shows totals to admins only', async ({ page, context, browser }) => {
  const { u } = await familyWithSample('Admin');
  await db.query('insert into platform_admins(user_id) values ($1)', [u.id]);
  await signIn(context, u);
  await page.goto('/profile');
  await page.getByRole('link', { name: 'Admin dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Admin', exact: true })).toBeVisible();
  await expect(page.getByText('Test family').first()).toBeVisible();
  await shot(page, 'admin');
  const other = await familyWithSample('Regular');
  const oc = await browser.newContext(); await signIn(oc, other.u);
  const p = await oc.newPage();
  await p.goto('http://localhost:4173/profile');
  await expect(p.getByRole('heading', { name: 'Profile' })).toBeVisible();
  await expect(p.getByRole('link', { name: 'Admin dashboard' })).toHaveCount(0);
  await p.goto('http://localhost:4173/admin');
  await expect(p.getByRole('heading', { name: "This page isn't available" })).toBeVisible();
  await oc.close();
});
