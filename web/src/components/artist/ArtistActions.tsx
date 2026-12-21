// The bar under an artist's header: play, shuffle (phone), follow and the ⋯ menu.
import type { ArtistSummary, Track } from '@slopify/contract';
import { useState } from 'react';
import { artUrl, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { addToPlaylist, addToQueue, createPlaylistWith, share } from '../../state/actions.ts';
import { flat, loadYourLibrary, unfollowArtist, yourLibrary } from '../../state/library.ts';
import { intents, session } from '../../state/session.ts';
import { isMobile, notify } from '../../state/ui.ts';
import { PauseGlyph, PlayGlyph, ShuffleGlyph } from '../controls/icons.tsx';
import { I } from '../track/trackMenu.tsx';
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu.tsx';

const Dots = () => (
  <svg viewBox="0 0 16 16" width="24" height="24" fill="currentColor"><path d="M3 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6.5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM16 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z" /></svg>
);

const told = (err: unknown) => notify(err instanceof Error ? err.message : String(err));

/** Whether the artist is followed, and the switch. It shows at once; Your Library follows. */
function useFollow(id: string): [followed: boolean, toggle: () => void] {
  const inLibrary = yourLibrary.use((l) => flat(l.items, 'artist').some((e) => e.artist.id === id));
  const [wanted, setWanted] = useState<boolean | null>(null);
  const followed = wanted ?? inLibrary;
  const toggle = () => {
    const next = !followed;
    setWanted(next);
    const sent: Promise<unknown> = next
      ? call(routes.followArtist, { params: { id }, body: {} }).then(() => loadYourLibrary()).catch(told)
      : unfollowArtist(id);
    void sent.finally(() => setWanted(null));
  };
  return [followed, toggle];
}

export function ArtistActions({ artist, tracks }: { artist: Pick<ArtistSummary, 'id' | 'name' | 'art'>; tracks: Track[] }) {
  const phone = isMobile.use();
  const here = session.use((s) => s?.context?.kind === 'artist' && s.context.id === artist.id);
  const showPause = session.use((s) => !!s?.playing) && here;
  const shuffled = session.use((s) => !!s && s.shuffle !== 'off');
  const playlists = flat(yourLibrary.use((l) => l.items), 'playlist').map((p) => p.playlist);
  const [followed, toggleFollow] = useFollow(artist.id);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const play = () => {
    if (here) void intents.toggle().catch(told);
    else if (tracks.length) void intents.play({ source: { kind: 'artist', id: artist.id } }).catch(told);
  };

  const items: MenuEntry[] = [
    { label: t('Add to queue'), icon: I.queue, onClick: () => void addToQueue(tracks) },
    { label: followed ? t('Unfollow') : t('Follow'), icon: I.follow, onClick: toggleFollow },
    { label: t('Go to radio'), icon: I.radio, onClick: () => navigate(to.radio('artist', artist.id)) },
    tracks.length ? { label: t('Add to playlist'), icon: I.plus, sub: [
      { label: t('New playlist'), icon: I.plus, onClick: () => void createPlaylistWith(tracks.slice(0, 1)) },
      // All of them in one go (one request, one toast); songs already there are asked about first.
      ...playlists.map((p) => ({ key: p.id, label: p.name, onClick: () => void addToPlaylist(p.id, tracks) })),
    ] } : null,
    { label: t('Share'), icon: I.share, onClick: () => void share({ path: to.artist(artist.id), title: artist.name }) },
  ];

  return (
    <div className="actions">
      <button className="bigplay" onClick={play} title={showPause ? t('Pause') : t('Play')}>
        {showPause ? <PauseGlyph size={24} /> : <PlayGlyph size={24} />}
      </button>
      {phone && (
        <button className={`iconbtn shuffle ${shuffled ? 'on' : ''}`} onClick={() => void intents.shuffle(shuffled ? 'off' : 'on').catch(told)} title={shuffled ? t('Disable shuffle') : t('Enable shuffle')}>
          <ShuffleGlyph size={24} />
        </button>
      )}
      <button className={`btn-secondary follow ${followed ? 'on' : ''}`} onClick={toggleFollow} title={followed ? t('Unfollow') : t('Follow')}>
        {followed ? t('Following') : t('Follow')}
      </button>
      <button className="iconbtn more" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }} title={t('More options for {name}', { name: artist.name })}>
        <Dots />
      </button>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)}
          header={{ image: artUrl(artist.art, 160), round: true, title: artist.name, sub: t('Artist') }} />
      )}
    </div>
  );
}
