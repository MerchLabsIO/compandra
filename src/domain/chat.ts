// @mention handling for event chat. Names can contain spaces, so mentions are tracked by id and
// matched back to "@Name" text; plain "@" text that wasn't picked from the list never notifies anyone.
export interface ChatMember { user_id: string; display_name: string; avatar_url: string | null; }
interface Named { id: string; name: string; }

/** The "@query" being typed just before the caret, if any. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const m = text.slice(0, caret).match(/(^|\s)@([^\s@]{0,30})$/);
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}
/** Ids of picked people whose "@Name" is still in the text. */
export const mentionsIn = (body: string, picked: Named[]) => [...new Set(picked.filter((p) => body.includes(`@${p.name}`)).map((p) => p.id))];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Splits a message into plain text and highlighted mentions. */
export function mentionParts(body: string, mentioned: Named[]): { text: string; mention?: string }[] {
  const names = mentioned.filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
  if (!names.length) return [{ text: body }];
  const re = new RegExp(`@(${names.map((n) => esc(n.name)).join('|')})`, 'g');
  const out: { text: string; mention?: string }[] = [];
  let i = 0;
  for (const m of body.matchAll(re)) {
    if (m.index! > i) out.push({ text: body.slice(i, m.index) });
    out.push({ text: m[0], mention: names.find((n) => n.name === m[1])!.id });
    i = m.index! + m[0].length;
  }
  if (i < body.length) out.push({ text: body.slice(i) });
  return out;
}
