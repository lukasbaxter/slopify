// The page a share link (/share/<token>) opens, for someone who is not signed
// in: what was shared, playable, with its password asked first when it has
// one. A link that ended, used up its plays or never existed all look the same.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, call, routes } from '../api/client.ts';
import { type Shared, SharePlayer } from '../components/share/SharePlayer.tsx';
import { t } from '../lib/i18n.ts';
import '../styles/share.css';

type State =
  | { is: 'loading' | 'locked' | 'unavailable' | 'empty' | 'failed' }
  | { is: 'open'; share: Shared };

function Lock({ token, onOpen }: { token: string; onOpen: () => void }) {
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      // The answer sets a cookie that opens the link for a few hours.
      await call(routes.unlockShare, { params: { token }, body: { password } });
      onOpen();
    } catch {
      setStatus(t('Password was not accepted.'));
    }
  };
  return (
    <section className="share-lock">
      <h1>{t('Password required')}</h1>
      <p>{t('Enter the password to listen to this shared music.')}</p>
      <form onSubmit={(e) => void submit(e)}>
        <input type="password" required aria-label={t('Share password')} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="share-primary">{t('Continue')}</button>
        <p className="share-status" role="status" aria-live="polite">{status}</p>
      </form>
    </section>
  );
}

export function Share({ token }: { token: string }) {
  const [state, setState] = useState<State>({ is: 'loading' });

  const load = useCallback(async () => {
    try {
      const share = await call(routes.publicShare, { params: { token } });
      setState(share.tracks.length ? { is: 'open', share } : { is: 'empty' });
    } catch (e) {
      const no = e instanceof ApiError ? e : null;
      setState({ is: no?.code === 'password_required' ? 'locked' : no?.status === 404 ? 'unavailable' : 'failed' });
    }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  // The tab is named after what is shared, and search engines are asked to stay away.
  useEffect(() => {
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex,nofollow';
    document.head.append(robots);
    return () => robots.remove();
  }, []);
  useEffect(() => {
    if (state.is !== 'open') { document.title = t('Shared music'); return; }
    const { share } = state;
    document.title = share.kind === 'track' && share.subtitle ? `${share.title} — ${share.subtitle}` : share.title;
  }, [state]);

  if (state.is === 'open') return <main className="share"><SharePlayer token={token} share={state.share} /></main>;
  return (
    <main className="share">
      <div className="share-wrap">
        {state.is === 'locked' ? <Lock token={token} onOpen={() => void load()} />
          : state.is === 'loading' ? <section className="share-error"><h1>{t('Loading shared music…')}</h1></section>
          : state.is === 'unavailable' ? <section className="share-error"><h1>{t('This link is unavailable')}</h1><p>{t('It may have expired or no longer exist.')}</p></section>
          : state.is === 'empty' ? <section className="share-error"><h1>{t('This shared item is unavailable')}</h1></section>
          : <section className="share-error"><h1>{t('Could not load this shared music')}</h1><p>{t('Please try again later.')}</p></section>}
      </div>
    </main>
  );
}
