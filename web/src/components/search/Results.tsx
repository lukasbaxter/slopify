import type { Track } from '@slopify/contract';
import type { ReactNode } from 'react';
import { artUrl } from '../../api/client.ts';
import { N_, t } from '../../lib/i18n.ts';
import { TrackRow } from '../track/TrackRow.tsx';
import { Card } from '../ui/Card.tsx';
import { type Hit, type HitActions, hitName, subOf } from './hits.ts';
import { SearchRow } from './SearchRow.tsx';
import { TopResult } from './TopResult.tsx';
import type { SearchResults } from './useSearch.ts';

export const SEARCH_TYPES = [N_('All'), N_('Songs'), N_('Artists'), N_('Albums'), N_('Playlists')] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

interface ResultsProps {
  r: SearchResults;
  type: SearchType;
  act: HitActions;
}

// Rows on the search page: any way of playing one records the query.
function SongRow({ track, n, act, highlight }: { track: Track; n: number; act: HitActions; highlight?: boolean }) {
  const hit: Hit = { kind: 'Song', item: track };
  return <TrackRow track={track} index={n} showArt highlight={highlight} onPlay={() => act.play(hit)} onOpen={() => act.open(hit)} />;
}

function Songs({ children }: { children: ReactNode }) {
  return (
    <section>
      <div className="shelf-head"><h2>{t('Songs')}</h2></div>
      <div className="tracklist" style={{ padding: 0 }}>{children}</div>
    </section>
  );
}

function Grid({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <div className="shelf-head"><h2>{title}</h2></div>
      <div className="grid">{children}</div>
    </section>
  );
}

/** Desktop: the Top result card beside four songs, then a grid per kind. `hi` is where the arrow keys are: 0 the Top result, then the songs. */
export function DesktopResults({ r, type, act, hi }: ResultsProps & { hi: number }) {
  const show = (ty: SearchType) => type === 'All' || type === ty;
  const top = r.top;
  return (
    <>
      {type === 'All' && top && (
        <div className="searchgrid">
          <section>
            <div className="shelf-head"><h2>{t('Top result')}</h2></div>
            <TopResult hit={top} highlight={hi === 0} onOpen={() => act.open(top)} onPlay={() => act.play(top)} />
          </section>
          <Songs>
            {r.tracks.slice(0, 4).map((x, i) => <SongRow key={x.id} track={x} n={i + 1} act={act} highlight={hi === i + 1} />)}
          </Songs>
        </div>
      )}

      {type === 'Songs' && r.tracks.length > 0 && (
        <Songs>
          {r.tracks.map((x, i) => <SongRow key={x.id} track={x} n={i + 1} act={act} />)}
        </Songs>
      )}
      {show('Artists') && r.artists.length > 0 && (
        <Grid title={t('Artists')}>
          {r.artists.map((a) => (
            <Card key={a.id} title={a.name} subtitle={t('Artist')} round image={artUrl(a.art, 320)}
              onOpen={() => act.open({ kind: 'Artist', item: a })} onPlay={() => act.radio(a)} />
          ))}
        </Grid>
      )}
      {show('Albums') && r.albums.length > 0 && (
        <Grid title={t('Albums')}>
          {r.albums.map((a) => (
            <Card key={a.id} title={a.title} subtitle={`${a.year ? `${a.year} • ` : ''}${a.artist.name || t('Album')}`} image={artUrl(a.art, 320)}
              onOpen={() => act.open({ kind: 'Album', item: a })} onPlay={() => act.play({ kind: 'Album', item: a })} />
          ))}
        </Grid>
      )}
      {show('Playlists') && r.playlists.length > 0 && (
        <Grid title={t('Playlists')}>
          {r.playlists.map((p) => (
            <Card key={p.id} title={p.name} subtitle={t('Playlist')} image={artUrl(p.art, 320)}
              onOpen={() => act.open({ kind: 'Playlist', item: p })} onPlay={() => act.play({ kind: 'Playlist', item: p })} />
          ))}
        </Grid>
      )}
    </>
  );
}

// Phone: Spotify's flat result list. The per-kind lists are each in score
// order, so the top result leads and the kinds take turns, then the tail of
// each. No headings, no Top result card.
function phoneRows(r: SearchResults, type: SearchType): Hit[] {
  const show = (ty: SearchType) => type === 'All' || type === ty;
  const rows: Hit[] = [];
  const seen = new Set<string>();
  const push = (hit: Hit) => { const k = `${hit.kind}:${hit.item.id}`; if (seen.has(k)) return; seen.add(k); rows.push(hit); };
  const songs: Hit[] = (show('Songs') ? r.tracks : []).map((item) => ({ kind: 'Song', item }));
  const artists: Hit[] = (show('Artists') ? r.artists : []).map((item) => ({ kind: 'Artist', item }));
  const albums: Hit[] = (show('Albums') ? r.albums : []).map((item) => ({ kind: 'Album', item }));
  const playlists: Hit[] = (show('Playlists') ? r.playlists : []).map((item) => ({ kind: 'Playlist', item }));
  if (r.top && show(`${r.top.kind}s` as SearchType)) push(r.top);
  for (const [list, n] of [[songs, 4], [artists, 2], [albums, 2], [playlists, 1]] as const) list.slice(0, n).forEach(push);
  for (const list of [songs, artists, albums, playlists]) list.forEach(push);
  return rows;
}

export function PhoneResults({ r, type, act, query }: ResultsProps & { query: string }) {
  const rows = phoneRows(r, type);
  if (!rows.length) {
    return (
      <div className="search-empty">
        <b>{t('Couldn’t find “{query}”', { query: query.trim() })}</b>
        <span>{t('Try searching again using a different spelling or keyword.')}</span>
      </div>
    );
  }
  return (
    <div className="searchlist">
      {rows.map((hit, n) => hit.kind === 'Song' ? (
        <div key={`s${hit.item.id}`} className={`srow-song ${n === 0 ? 'topresult' : ''}`}>
          <SongRow track={hit.item} n={r.tracks.indexOf(hit.item) + 1} act={act} />
        </div>
      ) : (
        <SearchRow key={`${hit.kind}${hit.item.id}`} className={n === 0 ? 'topresult' : ''} round={hit.kind === 'Artist'}
          image={artUrl(hit.item.art, 160)} name={hitName(hit)} sub={subOf(hit)}
          onClick={() => act.open(hit)} />
      ))}
    </div>
  );
}
