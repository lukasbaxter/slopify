// The profile menu's History page, built to stats.fm's user page: its
// Tailwind tokens (background #111111, foreground #181818, primary #1ed760,
// grey #a3a3a3 / #727272), its Container widths, the same sections in the
// same order with the same class recipes. Every number is the server's own
// count of the account's plays.
import { useEffect } from 'react';
import { artUrl } from '../api/client.ts';
import { Charts } from '../components/history/Charts.tsx';
import { fmtN } from '../components/history/format.ts';
import { ImportBox } from '../components/history/ImportBox.tsx';
import { Plays } from '../components/history/Plays.tsx';
import { RangePicker } from '../components/history/RangePicker.tsx';
import { StatTiles } from '../components/history/StatTiles.tsx';
import { TopLists } from '../components/history/TopLists.tsx';
import { UnmatchedListens } from '../components/history/Unmatched.tsx';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { me } from '../state/auth.ts';
import { loadStats, openHistory, range, stats } from '../state/history.ts';

// Hero band: bg-foreground pt-20; container; avatar 192 with a 2px page ring; name h1 extrabold.
function Hero({ total }: { total: number | null }) {
  const user = me.use();
  const name = user?.name || t('You');
  const avatar = artUrl(user?.avatar, 640);
  return (
    <div className="sf-hero">
      <div className="sf-container">
        <section className="sf-profile">
          <div className="sf-avatar-ring">
            <div className="sf-avatar" style={{ width: 192, height: 192 }}>
              {avatar && (
                <img src={avatar} alt="" onError={(e) => {
                  e.currentTarget.style.display = 'none';
                  (e.currentTarget.nextSibling as HTMLElement).style.display = 'grid';
                }} />
              )}
              <p style={avatar ? { display: 'none' } : undefined}>{name.slice(0, 1).toUpperCase()}</p>
            </div>
          </div>
          <div className="sf-profile-text">
            <span className="sf-name-row"><h1>{name}</h1></span>
            <span className="sf-handle">@{(user?.name || '').toLowerCase()}</span>
            {total !== null && (
              <div className="sf-friends">
                <span>{t('{n} streams', { n: fmtN(total) })}</span>
                <span className="sf-dot-wrap"><span className="sf-dot" /></span>
                <button className="sf-textbtn" onClick={() => navigate(to.settings())}>{t('Edit profile')}</button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export function History() {
  const which = range.use();
  const st = stats.use((all) => all[which]);
  useEffect(() => openHistory(), []);
  useEffect(() => { void loadStats(which); }, [which, st]);
  const loaded = st && !('error' in st) ? st : null;

  return (
    <div className="content sf">
      <Hero total={loaded ? loaded.total : null} />
      <div className="sf-container sf-body">
        {/* Range listbox (right on desktop) + the text-only stat cards. */}
        <section className="sf-stats-row">
          <RangePicker />
          <StatTiles stats={st} />
        </section>
        {loaded && (
          <>
            <TopLists stats={loaded} />
            <Charts stats={loaded} />
            <Plays />
          </>
        )}
        <UnmatchedListens />
        <ImportBox />
      </div>
    </div>
  );
}
