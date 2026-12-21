import { artUrl } from '../../api/client.ts';
import { PlayGlyph } from '../ui/Card.tsx';
import { type Hit, hitName, kindLabel } from './hits.ts';

/** The big card on the left of the results: the one best match. */
export function TopResult({ hit, highlight, onOpen, onPlay }: { hit: Hit; highlight: boolean; onOpen: () => void; onPlay: () => void }) {
  return (
    <div className={`topresult ${hit.kind === 'Artist' ? 'round' : ''} ${highlight ? 'hi' : ''}`} onClick={onOpen}>
      <img src={artUrl(hit.item.art, 320) ?? undefined} alt="" />
      <div>
        <h3>{hitName(hit)}</h3>
        {/* The round portrait already says "artist"; the pill only
            earns its place on the square kinds. */}
        {hit.kind !== 'Artist' && (
          <div className="kind">
            {hit.kind === 'Song' ? hit.item.artists.map((a) => a.name).join(', ') : hit.kind === 'Album' ? hit.item.artist.name : ''}
            <b>{kindLabel(hit.kind)}</b>
          </div>
        )}
      </div>
      <button className="card-play" onClick={(e) => { e.stopPropagation(); onPlay(); }}>
        <PlayGlyph />
      </button>
    </div>
  );
}
