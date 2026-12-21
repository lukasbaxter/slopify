// The row under the header: the big play button, shuffle, save, the ⋯ menu
// and the search-in-this-list field.
import type { Track } from '@slopify/contract';
import { useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { addToPlaylist, addToQueue, createPlaylistWith } from '../../state/actions.ts';
import { flat, yourLibrary } from '../../state/library.ts';
import { intents, session } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { Heart, PauseGlyph, PlayGlyph, ShuffleGlyph } from '../controls/icons.tsx';
import { I } from '../track/trackMenu.tsx';
import { ContextMenu, type MenuEntry, type MenuHeader } from '../ui/ContextMenu.tsx';
import { type PlaySource, playAll, sameSource } from './useCollection.ts';

const Dots = () => (
  <svg viewBox="0 0 16 16" width="24" height="24" fill="currentColor"><path d="M3 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6.5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM16 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z" /></svg>
);
const Magnifier = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M7 1.75a5.25 5.25 0 1 0 0 10.5 5.25 5.25 0 0 0 0-10.5zM.25 7a6.75 6.75 0 1 1 12.096 4.12l3.184 3.185a.75.75 0 1 1-1.06 1.06L11.284 12.18A6.75 6.75 0 0 1 .25 7z" /></svg>
);

// The queue takes so many songs at a time.
const QUEUE_MAX = 2000;
/** "Add to queue" for the whole page. */
export const queueEntry = (tracks: readonly Track[]): MenuEntry => ({
  label: t('Add to queue'), icon: I.queue,
  onClick: () => void (async () => { for (let at = 0; at < tracks.length; at += QUEUE_MAX) await addToQueue(tracks.slice(at, at + QUEUE_MAX)); })(),
});

/** "Add to playlist" for the whole page: all of them in one go, songs already there asked about first. `except`: the playlist the page itself shows. */
export function useAddToPlaylist(tracks: readonly Track[], except?: string): MenuEntry {
  const library = yourLibrary.use((l) => l.items);
  const first = tracks[0];
  if (!first) return null;
  return {
    label: t('Add to playlist'), icon: I.plus, sub: [
      { label: t('New playlist'), icon: I.plus, onClick: () => void createPlaylistWith([first]) },
      ...flat(library, 'playlist').filter((p) => p.playlist.id !== except)
        .map((p) => ({ key: p.playlist.id, label: p.playlist.name, onClick: () => void addToPlaylist(p.playlist.id, tracks) })),
    ],
  };
}

export interface ActionBarProps {
  name: string;
  tracks: readonly Track[];
  /** What the play button plays. Null while there is nothing to play yet. */
  source: PlaySource | null;
  menu: MenuEntry[];
  /** What the phone sheet says at its top. */
  header: MenuHeader;
  /** An album: the heart that keeps it in Your Library. */
  save?: { on: boolean; toggle: () => void };
  /** Search inside the list. */
  find?: { value: string; set: (value: string) => void; album?: boolean };
}

export function ActionBar({ name, tracks, source, menu, header, save, find }: ActionBarProps) {
  const phone = isMobile.use();
  const here = session.use((s) => sameSource(s?.context, source));
  const showPause = session.use((s) => !!s?.playing) && here;
  const shuffled = session.use((s) => (s?.shuffle ?? 'off') !== 'off');
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  return (
    <div className="actions">
      <button
        className="bigplay"
        onClick={() => { if (here) void intents.toggle(); else if (source && tracks.length) playAll(source); }}
        title={showPause ? t('Pause') : t('Play')}
      >
        {showPause ? <PauseGlyph size={24} /> : <PlayGlyph size={24} />}
      </button>
      <button className={`iconbtn shuffle ${shuffled ? 'on' : ''}`} onClick={() => void intents.shuffle(shuffled ? 'off' : 'on')} title={shuffled ? t('Disable shuffle') : t('Enable shuffle')}>
        <ShuffleGlyph size={24} />
      </button>
      {save && (
        <button className={`iconbtn ${save.on ? 'on' : ''}`} onClick={save.toggle} title={save.on ? t('Remove from Your Library') : t('Save to Your Library')}>
          <Heart on={save.on} size={24} />
        </button>
      )}
      <button className="iconbtn more" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: r.left, y: r.bottom + 4 }); }} title={t('More options for {name}', { name })}>
        <Dots />
      </button>
      {at && <ContextMenu x={at.x} y={at.y} items={menu} onClose={() => setAt(null)} header={header} />}
      {find && tracks.length > 8 && (
        <label className="within" title={t('Search in this list')}>
          <Magnifier />
          <input
            value={find.value} onChange={(e) => find.set(e.target.value)} spellCheck="false"
            placeholder={phone ? (find.album ? t('Find in album') : t('Find in playlist')) : (find.album ? t('Search in album') : t('Search in playlist'))}
          />
          {find.value && <button type="button" onClick={() => find.set('')} aria-label={t('Clear')}>×</button>}
        </label>
      )}
    </div>
  );
}
