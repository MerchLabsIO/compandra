// Turns the raw activity log into a readable "What's New" feed.
export interface NewsEntry { id: string; event_id: string; actor_id: string | null; entity_type: string; entity_id?: string | null; action: 'created' | 'updated' | 'deleted'; summary: string | null; is_quiet: boolean; created_at: string; }
export interface NewsGroup { key: string; actor_id: string | null; entity_type: string; action: NewsEntry['action']; count: number; names: string[]; latest: string; }

/** Mirrors public.is_news in the database. */
export const isNews = (a: NewsEntry) => a.actor_id != null && a.entity_type !== 'member'
  && (!a.is_quiet || (a.action === 'created' && ['packing', 'list', 'comment'].includes(a.entity_type)));

const WINDOW = 15 * 60 * 1000;
/** Entries newest first. Back-to-back actions of one kind by one person become one row. */
export function groupActivity(entries: NewsEntry[]): NewsGroup[] {
  const out: NewsGroup[] = [];
  let earliest = 0;
  for (const a of entries) {
    if (!isNews(a)) continue;
    const prev = out[out.length - 1];
    const t = new Date(a.created_at).getTime();
    if (prev && prev.actor_id === a.actor_id && prev.entity_type === a.entity_type && prev.action === a.action && earliest - t < WINDOW) {
      prev.count++;
      if (a.summary && named(a.entity_type) && !prev.names.includes(a.summary)) prev.names.push(a.summary);
    } else {
      out.push({ key: a.id, actor_id: a.actor_id, entity_type: a.entity_type, action: a.action, count: 1, names: a.summary && named(a.entity_type) ? [a.summary] : [], latest: a.created_at });
    }
    earliest = t;
  }
  return out;
}
// Travel logs its origin rather than a name, so it's described without one.
const named = (type: string) => type !== 'travel' && type !== 'event';

const nouns: Record<string, [string, string]> = {
  itinerary: ['an activity', 'activities'], travel: ['a travel booking', 'travel bookings'], stay: ['a stay', 'stays'],
  competition: ['a session', 'sessions'], packing: ['a packing item', 'packing items'], list: ['a list item', 'list items'],
  task: ['a task', 'tasks'], note: ['a note', 'notes'], document: ['a document', 'documents'], comment: ['a comment', 'comments'],
  participant: ['a person', 'people'],
};
const verbs = { created: 'added', updated: 'changed', deleted: 'removed' } as const;
export function newsText(g: Pick<NewsGroup, 'entity_type' | 'action' | 'count'>) {
  if (g.entity_type === 'event') return g.action === 'created' ? 'created this event' : 'updated the event details';
  const [one, many] = nouns[g.entity_type] ?? ['something', 'things'];
  return `${verbs[g.action]} ${g.count > 1 ? `${g.count} ${many}` : one}`;
}
const paths: Record<string, string> = { itinerary: '/agenda', travel: '/travel', stay: '/stay', competition: '/competition', packing: '/packing', list: '/lists', task: '/tasks', note: '/notes', document: '/documents', comment: '/agenda', participant: '/participants' };
export const newsPath = (type: string) => paths[type] ?? '';
