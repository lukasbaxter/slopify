// Spotify's profile page: avatar, top artists / tracks this month, playlists.
import { type CSSProperties, useMemo, useRef, useState } from 'react';
import { type Answer, artUrl, call, routes } from '../api/client.ts';
import { I } from '../components/track/trackMenu.tsx';
import { TrackRow } from '../components/track/TrackRow.tsx';
import { Card } from '../components/ui/Card.tsx';
import { ContextMenu } from '../components/ui/ContextMenu.tsx';
import { FittedTitle } from '../components/ui/FittedTitle.tsx';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { me } from '../state/auth.ts';
import { flat, yourLibrary } from '../state/library.ts';
import { intents } from '../state/session.ts';
import { isMobile, notify } from '../state/ui.ts';
import { AvatarInput, useLoad } from './settings/parts.tsx';

type Source = Parameters<typeof intents.play>[0]['source'];
const play = (source: Source, startTrackId?: string) =>
  void intents.play({ source, ...(startTrackId ? { startTrackId } : {}) }).catch((e: Error) => notify(e.message));

const Dots = () => (
  <svg viewBox="0 0 16 16" width="24" height="24" fill="currentColor"><path d="M3 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6.5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM16 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z" /></svg>
);

const thisMonth = (): Promise<Answer<typeof routes.historyStats>> => call(routes.historyStats, { query: { range: '4w', tzOffset: new Date().getTimezoneOffset() } });

export function Profile() {
  const user = me.use();
  const phone = isMobile.use();
  const library = yourLibrary.use((l) => l.items);
  const playlists = useMemo(() => flat(library, 'playlist').map((e) => e.playlist), [library]);
  const { value: stats, error } = useLoad(thisMonth);
  // Phone: top tracks capped at five behind "See all"; the ⋯ sheet's "Change photo".
  const [all, setAll] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [pictureFailed, setPictureFailed] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  if (!user) return null;

  const name = user.name || t('You');
  const initial = (name || '?').slice(0, 1).toUpperCase();
  const avatar = artUrl(user.avatar, 640);
  const shown = avatar && pictureFailed !== avatar;
  const tracks = (stats?.topTracks || []).slice(0, 10).map((x) => x.track);
  const artists = (stats?.topArtists || []).slice(0, 16).map((x) => x.artist);
  const topSongs: Source = { kind: 'tracks', ids: tracks.map((x) => x.id), name: t('Top tracks this month') };

  return (
    <div className="content" style={{ '--hero': '#4a4a4a' } as CSSProperties}>
      <header className="hero profile">
        <label className="hero-cover profile-avatar editable" title={t('Choose photo')}>
          {shown && <img key={avatar} src={avatar} alt="" onError={() => setPictureFailed(avatar)} />}
          <span className="profile-initial" style={{ display: shown ? 'none' : 'grid' }}>{initial}</span>
          <span className="hero-cover-edit">{t('Choose photo')}</span>
          <AvatarInput />
        </label>
        <div style={{ minWidth: 0 }}>
          <div className="kind">{t('Profile')}</div>
          <FittedTitle text={name} maxLines={2} />
          <p className="hero-meta">
            {phone ? (playlists.length === 1 ? t('1 public playlist') : t('{n} public playlists', { n: playlists.length }))
              : <b>{playlists.length === 1 ? t('1 Public Playlist') : t('{n} Public Playlists', { n: playlists.length })}</b>}
          </p>
        </div>
      </header>
      {phone ? (
        /* Spotify's profile: an outlined "Edit" pill + ⋯ under the name. */
        <div className="actions profile-actions">
          <label className="btn-secondary">
            {t('Edit')}
            <AvatarInput />
          </label>
          <button className="iconbtn more" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }} title={t('More options')}><Dots /></button>
          {menu && (
            <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
              header={{ icon: <span className="sheet-initial">{initial}</span>, title: name, sub: t('Profile') }}
              items={[
                { label: t('Change photo'), icon: I.photo, onClick: () => file.current?.click() },
                { label: t('Settings'), icon: I.gear, onClick: () => navigate(to.settings()) },
              ]} />
          )}
          <AvatarInput inputRef={file} />
        </div>
      ) : (
        <div className="actions slim" />
      )}
      <div className="pad">
        {error && <div className="banner error">{error}</div>}
        {artists.length > 0 && (
          <section>
            <div className="shelf-head"><h2>{t('Top artists this month')}</h2></div>
            <p className="shelf-sub">{t('Only visible to you')}</p>
            <div className="shelf">
              {artists.map((a) => (
                <Card key={a.id} title={a.name} subtitle={t('Artist')} round image={artUrl(a.art, 320)}
                  onOpen={() => navigate(to.artist(a.id))} onPlay={() => play({ kind: 'radio', seed: { kind: 'artist', id: a.id } })} />
              ))}
            </div>
          </section>
        )}
        {tracks.length > 0 && (
          <section>
            <div className="shelf-head"><h2>{t('Top tracks this month')}</h2></div>
            <p className="shelf-sub">{t('Only visible to you')}</p>
            <div className="tracklist" style={{ padding: 0 }}>
              {(phone && !all ? tracks.slice(0, 5) : tracks).map((track, i) => (
                <TrackRow key={track.id} track={track} index={i + 1} showArt onPlay={() => play(topSongs, track.id)} />
              ))}
            </div>
            {phone && tracks.length > 5 && (
              <button className="btn-secondary seeall" onClick={() => setAll((v) => !v)}>{all ? t('See less') : t('See all')}</button>
            )}
          </section>
        )}
        {playlists.length > 0 && (
          <section>
            <div className="shelf-head"><h2>{t('Public Playlists')}</h2></div>
            <div className="shelf">
              {playlists.map((p) => (
                <Card key={p.id} title={p.name} subtitle={t('By {name}', { name })} image={artUrl(p.art, 320)}
                  onOpen={() => navigate(to.playlist(p.id))} onPlay={() => play({ kind: 'playlist', id: p.id })} />
              ))}
            </div>
          </section>
        )}
        {!stats && !error && <p className="placeholder-note">{t('Loading…')}</p>}
      </div>
    </div>
  );
}
