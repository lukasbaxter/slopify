// Songs in the imported history that are not in the library, most listened
// first. Picking one opens a search of the library: say which song it is, or
// which album or artist its album or artist is, and its listens become plays.
import { useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { loadMoreUnmatched, refreshHistory, unmatched, type UnmatchedSong } from '../../state/history.ts';
import { fmtN, fromNow, fullDate } from './format.ts';
import { MatchPicker } from './MatchPicker.tsx';
import { Section } from './Section.tsx';

function Row({ song, open, onToggle }: { song: UnmatchedSong; open: boolean; onToggle: () => void }) {
  return (
    <>
      <a role="button" tabIndex={0} className="sf-stream" onClick={onToggle} title={t('Match to a song in your library')}>
        <div className="sf-stream-row">
          <div className="sf-stream-main">
            <div className="sf-stream-img"><div className="sf-ph" /></div>
            <div className="sf-stream-text">
              <h4 className="sf-truncate">{song.title}</h4>
              <p className="sf-truncate">{[song.artist, song.album].filter(Boolean).join(' • ')}</p>
            </div>
          </div>
          <p className="sf-stream-time" title={fullDate(song.lastAt)}>{song.listens === 1 ? t('1 stream') : t('{n} streams', { n: fmtN(song.listens) })} • {fromNow(song.lastAt)}</p>
        </div>
        {!open && <hr />}
      </a>
      {open && <MatchPicker song={song} onDone={() => { onToggle(); refreshHistory(); }} />}
    </>
  );
}

export function UnmatchedListens() {
  const list = unmatched.use();
  const [showAll, setShowAll] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  if (!list || !list.total) return null;
  const shown = showAll ? list.items : list.items.slice(0, 8);
  const next = async () => {
    setMore(true);
    await loadMoreUnmatched().catch(() => {});
    setMore(false);
  };
  return (
    <Section title={t('Not in your library')} description={t('{songs} songs with {listens} imported listens wait for a match', { songs: fmtN(list.total), listens: fmtN(list.listens) })}>
      {shown.map((song) => (
        <Row key={song.key} song={song} open={openKey === song.key} onToggle={() => setOpenKey((k) => (k === song.key ? null : song.key))} />
      ))}
      {!showAll && list.items.length > 8 && <a role="button" tabIndex={0} className="sf-showall" onClick={() => setShowAll(true)}>{t('show all')}</a>}
      {showAll && list.items.length < list.total && (
        more ? <div className="sf-spinner-wrap"><span className="sf-spinner" /></div>
          : <a role="button" tabIndex={0} className="sf-showall" onClick={() => void next()}>{t('show more')}</a>
      )}
    </Section>
  );
}
