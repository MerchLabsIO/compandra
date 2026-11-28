import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudOff, MessageCircle, SendHorizontal, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, EmptyState, PageLoader } from '@/components/ui/misc';
import { confirmDialog } from '@/components/ui/confirm';
import { friendlyError, rpc } from '@/data/api';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { activeMention, mentionParts, mentionsIn, type ChatMember } from '@/domain/chat';
import { useEvent } from './EventContext';

export interface ChatMessage { id: string; event_id: string; body: string; mentions: string[]; created_by: string | null; created_at: string; deleted_at: string | null; }

const dayLabel = (iso: string) => {
  const d = new Date(iso), now = new Date();
  const key = (x: Date) => x.toDateString();
  if (key(d) === key(now)) return 'Today';
  if (key(d) === key(new Date(now.getTime() - 86400000))) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function ChatPage() {
  const { b, userId } = useEvent();
  const eventId = b.event.id;
  const qc = useQueryClient();
  const online = navigator.onLine;
  const messages = useQuery({
    queryKey: ['chat', eventId], enabled: online,
    queryFn: async () => {
      const { data, error } = await supabase.from('event_messages').select('*').eq('event_id', eventId).order('created_at', { ascending: false }).limit(300);
      if (error) throw error;
      return (data as ChatMessage[]).reverse();
    },
  });
  const members = useQuery({ queryKey: ['chat-members', eventId], enabled: online, staleTime: 5 * 60_000, queryFn: () => rpc<ChatMember[]>('chat_members', { p_event: eventId }) });
  const people = members.data ?? [];
  const nameOf = (id: string | null) => (id === userId ? 'You' : people.find((p) => p.user_id === id)?.display_name ?? b.profiles.find((p) => p.id === id)?.display_name ?? 'Someone');
  const last = messages.data?.[messages.data.length - 1]?.id;

  // Reading the chat clears its unread count and any @mention notifications for this event.
  React.useEffect(() => {
    if (!last) return;
    rpc('mark_chat_seen', { p_event: eventId }).then(() => {
      void qc.invalidateQueries({ queryKey: ['unread-chat'] });
      void qc.invalidateQueries({ queryKey: ['notifications'] });
    }).catch(() => {});
  }, [last, eventId, qc]);

  const end = React.useRef<HTMLDivElement>(null);
  const first = React.useRef(true);
  React.useLayoutEffect(() => {
    if (!last) return;
    const nearBottom = window.innerHeight + window.scrollY > document.documentElement.scrollHeight - 320;
    if (first.current || nearBottom) end.current?.scrollIntoView({ block: 'end' });
    first.current = false;
  }, [last]);

  const [selected, setSelected] = React.useState<string | null>(null);
  if (!online && !messages.data) return <EmptyState icon={CloudOff} title="Chat needs a connection" body="Reconnect to read and send messages." />;
  if (messages.isLoading) return <PageLoader />;
  const list = messages.data ?? [];

  const remove = async (m: ChatMessage) => {
    if (!(await confirmDialog({ title: 'Delete this message?', body: 'It is removed for everyone.', action: 'Delete', destructive: true }))) return;
    const { error } = await supabase.from('event_messages').update({ deleted_at: new Date().toISOString() }).eq('id', m.id);
    if (error) toast.error(friendlyError(error));
    setSelected(null);
    void qc.invalidateQueries({ queryKey: ['chat', eventId] });
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pb-28 pt-4 lg:px-6 lg:pb-32">
      <h2 className="font-display text-[26px] font-bold">Chat</h2>
      <p className="mb-4 text-ink-soft">Everyone in this event can see these messages. Type @ to mention someone.</p>
      {!list.length && <EmptyState icon={MessageCircle} title="Start the conversation" body="Ask a question, share an update, or @mention someone to get their attention." />}
      <ol className="space-y-1" aria-label="Messages">
        {list.map((m, i) => {
          const prev = list[i - 1];
          const mine = m.created_by === userId;
          const newDay = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
          const grouped = !newDay && prev && prev.created_by === m.created_by && new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000;
          const mentionsMe = m.mentions.includes(userId);
          const profile = b.profiles.find((p) => p.id === m.created_by);
          const avatarSrc = profile?.avatar_url ?? people.find((p) => p.user_id === m.created_by)?.avatar_url;
          return (
            <li key={m.id}>
              {newDay && <div className="py-3 text-center text-sm font-semibold text-ink-soft">{dayLabel(m.created_at)}</div>}
              <div className={cn('flex items-end gap-2', mine ? 'justify-end' : 'justify-start', !grouped && 'mt-2.5')}>
                {!mine && <div className="w-8 shrink-0">{!grouped && <Avatar name={nameOf(m.created_by)} src={avatarSrc} size={32} />}</div>}
                <div className={cn('flex min-w-0 max-w-[80%] flex-col', mine ? 'items-end' : 'items-start')}>
                  {!grouped && <div className="mb-0.5 px-1 text-sm text-ink-soft">{mine ? '' : `${nameOf(m.created_by)}, `}{clock(m.created_at)}</div>}
                  <button type="button" disabled={!mine || !!m.deleted_at} onClick={() => setSelected(selected === m.id ? null : m.id)}
                    className={cn('max-w-full whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-left text-[17px] leading-snug',
                      m.deleted_at ? 'bg-sand italic text-ink-soft' : mine ? 'bg-teal text-white' : mentionsMe ? 'bg-gold-soft text-ink ring-1 ring-gold/40' : 'bg-card text-ink shadow-soft')}>
                    {m.deleted_at ? 'Message deleted' : mentionParts(m.body, m.mentions.map((id) => ({ id, name: nameOf(id) === 'You' ? people.find((p) => p.user_id === id)?.display_name ?? 'You' : nameOf(id) }))).map((part, k) =>
                      part.mention ? <strong key={k} className={cn('font-semibold', mine ? 'underline underline-offset-2' : part.mention === userId ? 'text-gold' : 'text-teal')}>{part.text}</strong> : <React.Fragment key={k}>{part.text}</React.Fragment>)}
                  </button>
                  {selected === m.id && <button type="button" onClick={() => remove(m)} className="mt-1 flex min-h-11 items-center gap-1.5 px-2 text-[15px] font-semibold text-danger"><Trash2 className="h-4 w-4" aria-hidden />Delete</button>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <div ref={end} />
      <Composer eventId={eventId} people={people.filter((p) => p.user_id !== userId)} onSent={(m) => {
        qc.setQueryData<ChatMessage[]>(['chat', eventId], (o) => (o && !o.some((x) => x.id === m.id) ? [...o, m] : o));
        requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' }));
      }} />
    </div>
  );
}

function Composer({ eventId, people, onSent }: { eventId: string; people: ChatMember[]; onSent: (m: ChatMessage) => void }) {
  const [text, setText] = React.useState('');
  const [picked, setPicked] = React.useState<ChatMember[]>([]);
  const [caret, setCaret] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [hi, setHi] = React.useState(0);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const active = activeMention(text, caret);
  const matches = active ? people.filter((p) => p.display_name.toLowerCase().split(/\s+/).some((w) => w.startsWith(active.query.toLowerCase())) || p.display_name.toLowerCase().startsWith(active.query.toLowerCase())).slice(0, 6) : [];
  React.useEffect(() => { setHi(0); }, [active?.query]);
  React.useLayoutEffect(() => { const t = ref.current; if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 140)}px`; } }, [text]);

  const choose = (p: ChatMember) => {
    if (!active) return;
    const insert = `@${p.display_name} `;
    const next = text.slice(0, active.start) + insert + text.slice(caret);
    const pos = active.start + insert.length;
    setText(next); setCaret(pos);
    setPicked((x) => (x.some((y) => y.user_id === p.user_id) ? x : [...x, p]));
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(pos, pos); });
  };
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    const mentions = mentionsIn(body, picked.map((p) => ({ id: p.user_id, name: p.display_name })));
    const { data, error } = await supabase.from('event_messages').insert({ event_id: eventId, body, mentions }).select().single();
    setBusy(false);
    if (error) { toast.error(friendlyError(error)); return; }
    setText(''); setPicked([]); setCaret(0);
    onSent(data as ChatMessage);
  };
  return (
    <div className="fixed inset-x-0 z-30 border-t border-line bg-paper/95 px-4 pb-3 pt-2.5 backdrop-blur bottom-[calc(4.5rem+env(safe-area-inset-bottom))] lg:bottom-0 lg:left-64 lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="relative mx-auto max-w-2xl">
        {matches.length > 0 && (
          <ul role="listbox" aria-label="People to mention" className="absolute bottom-full left-0 right-0 mb-2 overflow-hidden rounded-2xl bg-card shadow-lift">
            {matches.map((p, i) => (
              <li key={p.user_id} role="option" aria-selected={i === hi}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(p)} className={cn('flex min-h-12 w-full items-center gap-3 px-3.5 text-left font-medium', i === hi && 'bg-sand')}>
                  <Avatar name={p.display_name} src={p.avatar_url} size={30} />{p.display_name}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea ref={ref} rows={1} value={text} aria-label="Message" placeholder="Message everyone, or type @ to mention"
            onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={(e) => {
              if (matches.length) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setHi((hi + 1) % matches.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setHi((hi - 1 + matches.length) % matches.length); return; }
                if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[hi]); return; }
              }
              // Enter sends on a keyboard; on phones Return adds a line and the button sends.
              if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); void send(); }
            }}
            className="min-h-12 flex-1 resize-none rounded-2xl border border-line bg-card px-3.5 py-2.5 text-[17px] leading-snug text-ink placeholder:text-ink-soft/70 focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/25" />
          <button type="submit" aria-label="Send" disabled={busy || !text.trim()} className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-teal text-white disabled:opacity-40"><SendHorizontal className="h-5 w-5" /></button>
        </form>
      </div>
    </div>
  );
}
