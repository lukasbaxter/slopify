// Recent streams: the plays newest first, grouped by calendar day with a
// sticky day label. Eight to begin with; "show all" opens the endless list.
import { Fragment, useEffect, useRef, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { loadMorePlays, type Play, plays } from '../../state/history.ts';
import { dayLabel, fromNow, fullDate } from './format.ts';
import { I } from './icons.tsx';
import { Section } from './Section.tsx';

function PlayRow({ play }: { play: Play }) {
  const { track } = play;
  const cover = artUrl(track.art, 160);
  return (
    <a role="button" tabIndex={0} className="sf-stream" onClick={() => navigate(to.album(track.album.id))} title={t('Open album')}>
      <div className="sf-stream-row">
        <div className="sf-stream-main">
          <div className="sf-stream-img">{cover ? <img src={cover} alt="" loading="lazy" width={48} height={48} /> : <div className="sf-ph" />}</div>
          <div className="sf-stream-text">
            <h4 className="sf-truncate">{track.title}</h4>
            <p className="sf-truncate">{[track.artists.map((a) => a.name).join(', '), track.album.title].filter(Boolean).join(' • ')}</p>
          </div>
        </div>
        <p className="sf-stream-time" title={fullDate(play.at)}>{fromNow(play.at)}</p>
      </div>
      <hr />
    </a>
  );
}

export function Plays() {
  const { rows, more, done } = plays.use();
  const [showAll, setShowAll] = useState(false);

  // Infinite scroll once "show all" is open: the .content panel scrolls, not the window.
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showAll || done) return undefined;
    const el = endRef.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) void loadMorePlays(); }, { root: el.closest('.content'), rootMargin: '2000px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [showAll, done, rows]);

  const shown = showAll ? (rows ?? []) : (rows ?? []).slice(0, 8);
  const groups: { day: string; rows: Play[] }[] = [];
  for (const p of shown) {
    const day = dayLabel(p.at);
    const g = groups[groups.length - 1];
    if (g && g.day === day) g.rows.push(p); else groups.push({ day, rows: [p] });
  }

  return (
    <Section title={t('Recent streams')} description={t('Your recently played tracks')}>
      {rows === null ? (
        <ul className="sf-streams">{[0, 1, 2, 3].map((i) => <li key={i} className="sf-stream-skel"><span className="sf-skel-img" /><span className="sf-skel-text" style={{ width: '15rem' }} /><span className="sf-skel-text sf-right" style={{ width: '4rem' }} /></li>)}</ul>
      ) : rows.length === 0 ? (
        <div className="sf-empty sf-empty-icon">{I.musicOff}<p>{t("Looks like you don't have any recent streams")}</p></div>
      ) : (
        <>
          {groups.map((g) => (
            <Fragment key={g.day}>
              <p className="sf-day">{g.day}</p>
              {g.rows.map((p, i) => <PlayRow key={`${p.at}-${i}`} play={p} />)}
            </Fragment>
          ))}
          {!showAll && rows.length > 8 && <a role="button" tabIndex={0} className="sf-showall" onClick={() => setShowAll(true)}>{t('show all')}</a>}
          {showAll && !done && <div ref={endRef} className="sf-spinner-wrap">{more && <span className="sf-spinner" />}</div>}
          {showAll && done && <div className="sf-empty sf-empty-icon"><p>{t('No streams to load!')}</p></div>}
        </>
      )}
    </Section>
  );
}
