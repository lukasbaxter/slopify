// Two-step sign-in: a code from an authenticator app on top of the password.
import { type FormEvent, useRef, useState } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { refreshMe } from '../../state/auth.ts';
import { Field, Hint, Section, copyText, useLoad, useRun } from './parts.tsx';

/** Recovery codes are shown once, when they are made. */
function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <Hint gap>{t('Keep these recovery codes somewhere safe. Each one works once in place of a code, for when you do not have your phone. They are shown only now.')}</Hint>
      <textarea ref={box} className="settings-input" readOnly rows={Math.min(10, codes.length)} value={codes.join('\n')} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', height: 'auto', resize: 'none' }} onFocus={(e) => e.target.select()} />
      <div className="settings-actions">
        <button type="button" className="btn-secondary" onClick={() => copyText(codes.join('\n'), box.current)}>{t('Copy')}</button>
        <button type="button" className="primary" onClick={done}>{t('Done')}</button>
      </div>
    </>
  );
}

export function TwoStep() {
  const { value: state, reload } = useLoad(() => call(routes.twoStep));
  const { busy, run } = useRun();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const clear = () => { setPassword(''); setCode(''); };
  const changed = () => Promise.all([reload(), refreshMe()]);

  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not start'), async () => { setSetup(await call(routes.startTwoStep, { body: { password } })); clear(); });
  };
  const enable = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not turn on two-step sign-in'), async () => {
      const r = await call(routes.enableTwoStep, { body: { code: code.trim() } });
      setCodes(r.recoveryCodes); setSetup(null); clear();
      await changed();
    }, t('Two-step sign-in is on'));
  };
  const disable = () => void run(t('Could not turn off two-step sign-in'), async () => {
    await call(routes.disableTwoStep, { body: { password, code: code.trim() } });
    clear();
    await changed();
  }, t('Two-step sign-in is off'));
  const renew = () => void run(t('Could not make new recovery codes'), async () => {
    const r = await call(routes.newRecoveryCodes, { body: { password } });
    setCodes(r.recoveryCodes); clear();
    await reload();
  });

  const passwordField = (
    <Field label={t('Password')}>
      <input className="settings-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
    </Field>
  );
  const codeField = (hint: string) => (
    <Field label={t('Code')} hint={hint} style={{ marginTop: 10 }}>
      <input className="settings-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" spellCheck="false" />
    </Field>
  );

  return (
    <Section id="two-step" title={t('Two-step sign-in')}>
      {codes ? <RecoveryCodes codes={codes} done={() => setCodes(null)} /> : setup ? (
        <form className="lb-form" onSubmit={enable}>
          <Hint gap>{t('Add this key to your authenticator app, then type the code the app shows.')}</Hint>
          <Field label={t('Key')} hint={<a href={setup.uri}>{t('Open in an authenticator app on this device')}</a>}>
            <input className="settings-input" readOnly value={setup.secret} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }} onFocus={(e) => e.target.select()} />
          </Field>
          {codeField(t('Nothing changes until a code from the app is confirmed.'))}
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || code.trim().length < 6}>{t('Turn on')}</button>
            <button type="button" className="btn-secondary" onClick={() => { setSetup(null); clear(); }}>{t('Cancel')}</button>
          </div>
        </form>
      ) : state?.enabled ? (
        <form className="lb-form" onSubmit={(e) => e.preventDefault()}>
          <Hint gap>
            {t('On. Signing in takes your password and a code from your authenticator app.')}{' '}
            {state.recoveryCodesLeft === 1 ? t('1 recovery code left.') : t('{n} recovery codes left.', { n: state.recoveryCodesLeft })}
          </Hint>
          {passwordField}
          {codeField(t('From your authenticator app, or a recovery code. Only needed to turn it off.'))}
          <div className="settings-actions">
            <button type="button" className="btn-secondary" disabled={busy || !password} onClick={renew}>{t('New recovery codes')}</button>
            <button type="button" className="btn-secondary" disabled={busy || !password || code.trim().length < 6} onClick={disable}>{t('Turn off')}</button>
          </div>
        </form>
      ) : (
        <form className="lb-form" onSubmit={start}>
          <Hint gap>{t('Off. Turn it on and signing in takes a code from an authenticator app as well as your password.')}</Hint>
          {passwordField}
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || !password || !state}>{t('Set up')}</button>
          </div>
        </form>
      )}
    </Section>
  );
}
