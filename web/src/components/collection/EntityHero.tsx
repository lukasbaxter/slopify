// The top of a page that is a list of songs: the cover, what it is, its
// title, and a line about whose it is and how long.
import type { Track } from '@slopify/contract';
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { type Rgb, heroTint, inkOn, phoneHero, vibrantColor } from '../../lib/color.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { me } from '../../state/auth.ts';
import { artistArt, loadCatalog } from '../../state/home.ts';
import { isMobile } from '../../state/ui.ts';
import { FittedTitle } from '../ui/FittedTitle.tsx';

const parts = (ms: number) => { const s = Math.round(ms / 1000); return { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60), sec: s % 60 }; };
function fullDuration(ms: number): string {
  const { h, m, sec } = parts(ms);
  return h ? t('{h} hr {m} min', { h, m }) : t('{m} min {sec} sec', { m, sec });
}
/** Spotify's phone headers: "3h 7min", "9min 39sec". */
export function shortDuration(ms: number): string {
  const { h, m, sec } = parts(ms);
  return h ? t('{h}h {m}min', { h, m }) : t('{m}min {sec}sec', { m, sec });
}
export const totalMs = (tracks: readonly Track[]) => tracks.reduce((sum, x) => sum + x.durationMs, 0);

/**
 * The page's colour: a fixed one (a mix, Liked Songs), else the prominent
 * colour of the cover once the picture has been sampled. It goes on the page
 * wrapper so the band behind the action bar sees it too, not just the header.
 */
export function useHero(art: string | null | undefined, fixed?: string | null): { style: CSSProperties | undefined; tinted: boolean } {
  const phone = isMobile.use();
  const [rgb, setRgb] = useState<Rgb | null>(null);
  const url = fixed ? null : artUrl(art, 160);
  useEffect(() => {
    let alive = true;
    void vibrantColor(url).then((c) => { if (alive) setRgb(c); });
    return () => { alive = false; };
  }, [url]);
  const tint = fixed ? null : heroTint(rgb, phone);
  const hero = fixed ? (phone ? phoneHero(fixed) : fixed) : tint;
  return { style: hero ? ({ '--hero': hero } as CSSProperties) : undefined, tinted: !!tint };
}

/** Shown until a page knows what it is about. Desktop only: a phone has no black "dots" pane between pages; there the page slides in with a skeleton title and fills as the data lands. */
export const LoadingPage = () => (
  <div className="content loading-screen">
    <div className="dots"><i /><i /><i /></div>
  </div>
);

// Shows `lo` at once and swaps to `hi` when it has loaded.
function ProgressiveImg({ lo, hi }: { lo: string | null; hi: string | null }) {
  const [src, setSrc] = useState(lo ?? hi);
  useEffect(() => {
    if (!hi || !lo) { setSrc(hi); return undefined; }
    let alive = true;
    setSrc(lo);
    const img = new Image();
    img.onload = () => { if (alive) setSrc(hi); };
    img.src = hi;
    return () => { alive = false; };
  }, [lo, hi]);
  return <img src={src ?? undefined} alt="" />;
}

/** The cover. With `onEdit` it is a button that offers to choose another picture. */
export function HeroCover({ art, onEdit }: { art: string | null | undefined; onEdit?: () => void }) {
  return (
    <button className={`hero-cover ${onEdit ? 'editable' : ''}`} onClick={onEdit} title={onEdit ? t('Choose photo') : undefined} disabled={!onEdit}>
      <ProgressiveImg lo={artUrl(art, 320)} hi={artUrl(art, 640)} />
      {onEdit && <span className="hero-cover-edit">{t('Choose photo')}</span>}
    </button>
  );
}

/** A mix's cover. Phone: the Home card's composite, the photo with the mix-name band (`band`; none when the server drew the whole cover). */
export function MixCover({ art, color, band }: { art: string | null | undefined; color: string; band?: string | null }) {
  const phone = isMobile.use();
  if (!phone) return <HeroCover art={art} />;
  return (
    <div className="hero-cover mixart" style={{ '--mix': color, '--mix-ink': inkOn(color) } as CSSProperties}>
      <img src={artUrl(art, 640) ?? undefined} alt="" />
      {band && <div className="mixband">{band}</div>}
    </div>
  );
}

// Whose it is. Desktop: inline at the start of the one meta line.
// Phone (Spotify iOS): an owner line of its own, avatar + name in bold.

/** An album's artist, and the year on desktop. */
export function ByArtist({ artist, year }: { artist: { id: string; name: string }; year: number | null }) {
  const phone = isMobile.use();
  // Credits carry no picture; the catalogue knows the artist's.
  const art = artistArt.use((m) => m[artist.id]);
  useEffect(() => { void loadCatalog(); }, []);
  const avatar = artUrl(art, 64);
  const face = avatar && <img className="hero-avatar" src={avatar} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />;
  const link = <button className="rowlink strong" onClick={() => navigate(to.artist(artist.id))}>{artist.name}</button>;
  if (phone) return <span className="hero-owner">{face}{link}</span>;
  return <>{face}{link}{year ? <> • {year}</> : null}{' • '}</>;
}

/** The listener: playlists and Liked Songs are their own. */
export function ByOwner() {
  const phone = isMobile.use();
  const user = me.use();
  const link = <button className="rowlink strong" onClick={() => navigate(to.profile())}>{user?.name || t('You')}</button>;
  if (!phone) return <>{link}{' • '}</>;
  const avatar = artUrl(user?.avatar, 64);
  return (
    <span className="hero-owner">
      {avatar
        ? <img className="hero-avatar" src={avatar} alt="" />
        : <span className="hero-avatar initial" style={{ display: 'grid' }}>{(user?.name || '?').slice(0, 1).toUpperCase()}</span>}
      {link}
    </span>
  );
}

/** "Made for you": mixes, Top Songs and radio stations. */
export function ByMix({ color, sub }: { color: string; sub: string | null }) {
  const phone = isMobile.use();
  if (!phone) return <><b>{t('Made for you')}</b>{sub ? ` • ${sub}` : ''}{' • '}</>;
  return (
    <span className="hero-owner">
      <span className="hero-avatar mixmark" style={{ '--mix': color, '--mix-ink': inkOn(color) } as CSSProperties}>
        <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor"><path d="M6 3v7.4A2.5 2.5 0 1 0 7.5 12.7V5.2l6-1.5v5.7A2.5 2.5 0 1 0 15 11.7V1.5L6 3z" /></svg>
      </span>
      <b>{t('Made for you')}</b>
    </span>
  );
}

export interface EntityHeroProps {
  /** "Playlist", "Album", "Single". */
  kind: string;
  /** Empty while it is not known yet: a skeleton line stands in. */
  title: string;
  cover: ReactNode;
  tinted?: boolean;
  /** The title is a button that opens "Edit details". */
  onEdit?: () => void;
  /** Whose it is: one of the By... above. */
  by: ReactNode;
  /** Phone: the grey line under the owner, "Playlist • 3h 7min" / "Album • 2025". */
  stats: string;
  tracks: readonly Track[];
}

export function EntityHero({ kind, title, cover, tinted = false, onEdit, by, stats, tracks }: EntityHeroProps) {
  const phone = isMobile.use();
  const total = totalMs(tracks);
  return (
    <header className={`hero ${tinted ? 'tinted' : ''}`}>
      {cover}
      <div style={{ minWidth: 0 }}>
        <div className="kind">{kind}</div>
        {onEdit ? (
          <button className="hero-title-edit" onClick={onEdit} title={t('Edit details')}>
            <FittedTitle text={title} maxLines={2} />
          </button>
        ) : title ? (
          <FittedTitle text={title} maxLines={2} />
        ) : (
          <i className="sk-line sk-title" aria-hidden="true" />
        )}
        {phone ? (
          <p className="hero-meta phone">
            {by}
            <span className="hero-stats">{stats}</span>
          </p>
        ) : (
          <p className="hero-meta">
            {by}
            {t('{n} songs', { n: tracks.length })}
            {total ? `, ${fullDuration(total)}` : ''}
          </p>
        )}
      </div>
    </header>
  );
}
