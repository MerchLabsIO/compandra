import * as React from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { Avatar, Badge, EmptyState, PageLoader } from '@/components/ui/misc';
import { rpc } from '@/data/api';
import { supabase } from '@/lib/supabase';
import { formatDayShort, nowInZone, addDays, timeAgo } from '@/domain/time';
import { groupActivity, newsPath, newsText, type NewsEntry } from '@/domain/news';
import { useEvent } from './EventContext';

const DAYS = 30;
export function WhatsNewPage() {
  const { b, personName, userId } = useEvent();
  const qc = useQueryClient();
  const eventId = b.event.id;
  const [lastSeen, setLastSeen] = React.useState<string | null | undefined>(undefined);
  // Mark the event as seen once per visit, remembering the previous visit so new entries can be highlighted.
  React.useEffect(() => {
    let live = true;
    rpc<string | null>('mark_event_seen', { p_event: eventId })
      .then((prev) => { if (live) setLastSeen(prev ?? new Date(Date.now() - 14 * 86400000).toISOString()); })
      .catch(() => { if (live) setLastSeen(null); })
      .finally(() => { void qc.invalidateQueries({ queryKey: ['unseen'] }); void qc.invalidateQueries({ queryKey: ['notifications'] }); });
    return () => { live = false; };
  }, [eventId, qc]);
  const feed = useQuery({
    queryKey: ['whats-new', eventId, b.activity[0]?.id],
    enabled: navigator.onLine,
    queryFn: async () => {
      const since = new Date(Date.now() - DAYS * 86400000).toISOString();
      const { data, error } = await supabase.from('activity_log').select('id,event_id,actor_id,entity_type,entity_id,action,summary,is_quiet,created_at')
        .eq('event_id', eventId).gt('created_at', since).order('created_at', { ascending: false }).limit(400);
      if (error) throw error;
      return data as NewsEntry[];
    },
  });
  if (feed.isLoading || lastSeen === undefined && navigator.onLine) return <PageLoader />;
  const entries = feed.data ?? (b.activity as NewsEntry[]);
  const groups = groupActivity(entries);
  const today = nowInZone(b.event.timezone).date;
  const dayLabel = (iso: string) => { const d = nowInZone(b.event.timezone, new Date(iso)).date; return d === today ? 'Today' : d === addDays(today, -1) ? 'Yesterday' : formatDayShort(d); };
  const byDay: { label: string; items: typeof groups }[] = [];
  for (const g of groups) { const label = dayLabel(g.latest); const last = byDay[byDay.length - 1]; if (last?.label === label) last.items.push(g); else byDay.push({ label, items: [g] }); }
  const base = `/events/${eventId}`;
  return (
    <div className="mx-auto max-w-2xl p-4 lg:p-6">
      <h2 className="font-display text-[26px] font-bold">What's New</h2>
      <p className="mb-4 text-ink-soft">Everything added or changed in the last {DAYS} days.</p>
      {!groups.length ? <EmptyState icon={Sparkles} title="Nothing new yet" body="When anyone adds or changes something in this event, it shows up here." /> : (
        <div className="space-y-6">{byDay.map((d) => (
          <section key={d.label} aria-label={d.label}>
            <h3 className="mb-2 font-display text-lg font-semibold">{d.label}</h3>
            <ul className="space-y-2">{d.items.map((g) => {
              const who = personName(g.actor_id);
              const isNew = !!lastSeen && g.actor_id !== userId && g.latest > lastSeen;
              const profile = b.profiles.find((p) => p.id === g.actor_id);
              return (
                <li key={g.key}>
                  <Link to={`${base}${newsPath(g.entity_type)}`} className="flex gap-3 rounded-2xl bg-card p-3.5 shadow-soft">
                    <Avatar name={profile?.display_name ?? who} src={profile?.avatar_url} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block leading-snug"><strong className="font-semibold">{who}</strong> {newsText(g)}</span>
                      {g.names.length > 0 && <span className="mt-0.5 block break-words text-[15px] text-ink-soft">{g.names.slice(0, 3).join(', ')}{g.names.length > 3 ? `, and ${g.names.length - 3} more` : ''}</span>}
                      <span className="mt-1 flex items-center gap-2 text-sm text-ink-soft">{timeAgo(g.latest)}{isNew && <Badge tone="accent">New</Badge>}</span>
                    </span>
                  </Link>
                </li>
              );
            })}</ul>
          </section>
        ))}</div>
      )}
    </div>
  );
}
