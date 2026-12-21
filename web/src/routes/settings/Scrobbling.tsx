// Sending what is played to a listening-history service: ListenBrainz (or
// anything that speaks its API) with a token, Last.fm by allowing it there.
import { type FormEvent, Fragment, type ReactNode, useEffect, useState } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { onChange } from '../../state/session.ts';
import { Field, Hint, Section, useLoad, useRun } from './parts.tsx';

// A translated sentence with a link (or other node) where a {name} stands.
const rich = (s: string, nodes: Record<string, ReactNode>) => s.split(/(\{\w+\})/).map((part, i) => {
  const n = /^\{(\w+)\}$/.exec(part);
  return n && nodes[n[1]!] ? <Fragment key={i}>{nodes[n[1]!]}</Fragment> : part;
});

export function useScrobbling() {
  const state = useLoad(() => call(routes.scrobbling));
  const { reload } = state;
  useEffect(() => onChange('scrobbling', () => void reload()), [reload]);
  return state;
}

/** "On, as name" for the phone's row. */
export function scrobblingSummary(s: ReturnType<typeof useScrobbling>['value']) {
  const user = s?.listenbrainz.connected ? s.listenbrainz.username : s?.lastfm.username;
  if (!s || (!s.listenbrainz.connected && !s.lastfm.username)) return t('Off');
  return user ? t('On, as {user}', { user }) : t('On, as your account');
}

export function Scrobbling({ phone = false }: { phone?: boolean }) {
  const { value: s, setValue } = useScrobbling();
  const { busy, run } = useRun();
  const [token, setToken] = useState('');
  const [saved, setSaved] = useState(false);
  const [lastfmAsked, setLastfmAsked] = useState(false);
  const lb = s?.listenbrainz;
  const fm = s?.lastfm;

  const link = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not save the token'), async () => {
      setValue(await call(routes.listenbrainzLink, { body: { token: token.trim() } }));
      setToken(''); setSaved(true); setTimeout(() => setSaved(false), 2500);
    });
  };
  const unlink = () => void run(t('Could not disconnect'), async () => setValue(await call(routes.listenbrainzUnlink)));
  const lastfmStart = () => void run(t('Could not reach Last.fm'), async () => {
    const { url } = await call(routes.lastfmStart);
    window.open(url, '_blank', 'noreferrer');
    setLastfmAsked(true);
  });
  const lastfmFinish = () => void run(t('Could not link Last.fm'), async () => { setValue(await call(routes.lastfmFinish)); setLastfmAsked(false); }, t('Last.fm linked'));
  const lastfmUnlink = () => void run(t('Could not disconnect'), async () => setValue(await call(routes.lastfmUnlink)));

  const status = lb?.connected ? (lb.username ? t('Scrobbling as {user}.', { user: lb.username }) : t('Scrobbling as your account.')) : t('Scrobbling is off until a token is saved.');
  const tokenField = (
    <Field label={t('ListenBrainz user token')}>
      <input className="settings-input" type="password" value={token} onChange={(e) => setToken(e.target.value)} spellCheck="false" placeholder="xxxxxxxx-xxxx-…" />
    </Field>
  );
  const waiting = !!s?.waiting && (s.waiting === 1 ? t('1 play is waiting to be sent.') : t('{n} plays are waiting to be sent.', { n: s.waiting }));
  const lastfm = fm?.available && (
    fm.username ? (
      <div className="settings-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={lastfmUnlink}>{t('Disconnect Last.fm')}</button>
        <span className="settings-hint" style={{ margin: 0 }}>{t('Scrobbling to Last.fm as {user}.', { user: fm.username })}</span>
      </div>
    ) : (
      <div className="settings-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={lastfmStart}>{t('Connect Last.fm')}</button>
        {lastfmAsked && <button type="button" className="primary" disabled={busy} onClick={lastfmFinish}>{t('I have allowed it')}</button>}
        <span className="settings-hint" style={{ margin: 0 }}>{lastfmAsked ? t('Allow Slopify on the Last.fm page that opened, then come back here.') : t('Last.fm is not linked.')}</span>
      </div>
    )
  );

  if (phone) {
    return (
      <form className="pad settings" onSubmit={link}>
        <p className="settings-caption">{t('Every song you play for at least half its length is sent to ListenBrainz as a listen. Get the token from listenbrainz.org, under Settings.')}</p>
        {lb?.available === false ? <p className="settings-caption">{t('This server has no ListenBrainz address set.')}</p> : tokenField}
        <button type="submit" className="settings-save" disabled={busy || !token.trim() || lb?.available === false}>{saved ? t('Saved') : t('Save')}</button>
        <p className="settings-caption">{status}{waiting ? ` ${waiting}` : ''}</p>
        {lb?.connected && <button type="button" className="settings-disconnect" onClick={unlink}>{t('Disconnect')}</button>}
        {lastfm}
      </form>
    );
  }
  return (
    <Section id="scrobbling" title={t('Scrobbling & discovery')}>
      <Hint gap>
        {rich(t('Every song you play for at least half its length is sent to {service} as a listen.'), { service: <a href="https://listenbrainz.org" target="_blank" rel="noreferrer">ListenBrainz</a> })}
        {' '}{t('Get the token from listenbrainz.org → Settings.')}
      </Hint>
      {lb?.available === false ? <Hint>{t('This server has no ListenBrainz address set.')}</Hint> : (
        <form className="lb-form" onSubmit={link}>
          {tokenField}
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || !token.trim()}>{saved ? t('Saved') : t('Save')}</button>
            {lb?.connected && <button type="button" className="btn-secondary" disabled={busy} onClick={unlink}>{t('Disconnect')}</button>}
            <span className="settings-hint" style={{ margin: 0 }}>{status}</span>
          </div>
        </form>
      )}
      {lastfm}
      {waiting && <Hint>{waiting}</Hint>}
    </Section>
  );
}
