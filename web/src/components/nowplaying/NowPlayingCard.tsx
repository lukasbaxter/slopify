import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { session } from '../../state/session.ts';
import { panel } from '../../state/ui.ts';
import { ArtistLinks } from '../track/TrackRow.tsx';
import { QueueRow } from './QueueRow.tsx';

/** Now Playing view: cover, track, then stacked section cards. */
export function NowPlayingCard() {
  const current = session.use((s) => s?.current ?? null);
  const upNext = session.use((s) => s?.upNext[0] ?? null);
  const track = current?.track ?? null;
  const art = artUrl(track?.art, 640);

  return (
    <>
      {art ? <img className="npv-art" src={art} alt="" /> : <div className="npv-art" />}

      <div className="npv-track">
        <div style={{ minWidth: 0 }}>
          <div
            className="npv-title"
            role={track ? 'button' : undefined}
            onClick={() => track && navigate(to.album(track.album.id))}
            style={{ cursor: track ? 'pointer' : 'default' }}
          >
            {track?.title || t('Nothing playing')}
          </div>
          <div className="npv-artist" style={{ cursor: 'default' }}>
            {track && <ArtistLinks artists={track.artists} fallback={track.albumArtist.name} className="npv-artist-link" />}
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head"><h2>{t('About the artist')}</h2></div>
        <p className="placeholder-note">
          {t('Artist images, monthly listeners and bios need a metadata provider. Not wired up yet.')}
        </p>
      </section>

      <section className="section">
        <div className="section-head"><h2>{t('Credits')}</h2></div>
        <p className="placeholder-note">
          {t('Performer and writer credits come from MusicBrainz. They will fill in as the retag completes.')}
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>{t('Next in queue')}</h2>
          <button onClick={() => panel.set('queue')}>{t('Open queue')}</button>
        </div>
        {upNext ? (
          <QueueRow entry={upNext} />
        ) : (
          <p className="placeholder-note" style={{ margin: 0 }}>
            {current ? t('Nothing queued after this track.') : t('Your queue is empty.')}
          </p>
        )}
      </section>
    </>
  );
}
