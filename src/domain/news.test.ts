import { describe, expect, it } from 'vitest';
import { groupActivity, isNews, newsText, type NewsEntry } from './news';

let n = 0;
const e = (o: Partial<NewsEntry> & { at: string }): NewsEntry => ({ id: String(n++), event_id: 'e', actor_id: 'sav', entity_type: 'packing', action: 'created', summary: 'Socks', is_quiet: false, created_at: o.at, ...o });
describe('news feed', () => {
  it('groups back-to-back additions by one person, newest first', () => {
    const g = groupActivity([
      e({ at: '2026-11-27T20:10:00Z', summary: 'Hats', is_quiet: true }),
      e({ at: '2026-11-27T20:09:00Z', summary: 'Socks', is_quiet: true }),
      e({ at: '2026-11-27T20:08:00Z', summary: 'Socks', is_quiet: true }),
      e({ at: '2026-11-27T20:07:00Z', actor_id: 'mom', entity_type: 'itinerary', summary: 'Lunch' }),
      e({ at: '2026-11-27T18:00:00Z', summary: 'Towels', is_quiet: true }),
    ]);
    expect(g.map((x) => [x.actor_id, x.count])).toEqual([['sav', 3], ['mom', 1], ['sav', 1]]);
    expect(g[0].names).toEqual(['Hats', 'Socks']);
    expect(newsText(g[0])).toBe('added 3 packing items');
    expect(newsText(g[1])).toBe('added an activity');
  });
  it('skips checkmarks, reordering, and membership changes', () => {
    expect(isNews(e({ at: 'x', action: 'updated', is_quiet: true }))).toBe(false);
    expect(isNews(e({ at: 'x', entity_type: 'member' }))).toBe(false);
    expect(isNews(e({ at: 'x', actor_id: null }))).toBe(false);
    expect(isNews(e({ at: 'x', entity_type: 'comment', is_quiet: true }))).toBe(true);
  });
  it('describes the event itself and hides travel origins', () => {
    expect(newsText({ entity_type: 'event', action: 'created', count: 1 })).toBe('created this event');
    expect(groupActivity([e({ at: '2026-11-27T20:00:00Z', entity_type: 'travel', summary: 'ATL' })])[0].names).toEqual([]);
    expect(newsText({ entity_type: 'travel', action: 'updated', count: 2 })).toBe('changed 2 travel bookings');
  });
});
