import { describe, expect, it } from 'vitest';
import { activeMention, mentionParts, mentionsIn } from './chat';

describe('chat mentions', () => {
  it('finds the @query being typed', () => {
    expect(activeMention('Hi @gra', 7)).toEqual({ start: 3, query: 'gra' });
    expect(activeMention('@', 1)).toEqual({ start: 0, query: '' });
    expect(activeMention('email me@home', 13)).toBeNull();
    expect(activeMention('Hi @Grandma Jo thanks', 21)).toBeNull();
  });
  it('keeps only picked people still named in the text', () => {
    const picked = [{ id: 'g', name: 'Grandma Jo' }, { id: 's', name: 'Sav' }];
    expect(mentionsIn('@Grandma Jo can you bring snacks?', picked)).toEqual(['g']);
    expect(mentionsIn('hello', picked)).toEqual([]);
  });
  it('highlights multi-word and overlapping names', () => {
    const parts = mentionParts('@Jo and @Jo Ann, see you', [{ id: 'a', name: 'Jo' }, { id: 'b', name: 'Jo Ann' }]);
    expect(parts).toEqual([{ text: '@Jo', mention: 'a' }, { text: ' and ' }, { text: '@Jo Ann', mention: 'b' }, { text: ', see you' }]);
    expect(mentionParts('no mentions', [])).toEqual([{ text: 'no mentions' }]);
  });
});
