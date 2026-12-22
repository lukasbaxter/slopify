import { type FormEvent, useEffect, useState } from 'react';
import { ApiError, call, routes } from '../api/client.ts';
import { LoginMark } from '../components/shell/icons.tsx';
import { t } from '../lib/i18n.ts';
import { me, refreshMe, register, signIn, signInWithMailCode } from '../state/auth.ts';

/** The first password: the server refuses everything else until the account has chosen one. */
export function ChangePassword() {
  const user = me.use();
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pw.length < 8) return setErr(t('Use 8 characters or more.'));
    if (pw !== again) return setErr(t('The two passwords differ.'));
    setBusy(true);
    setErr(null);
    try {
      await call(routes.changePassword, { body: { password: pw } });
      await refreshMe();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="login">
      <form onSubmit={submit}>
        <h1>{t('Choose a new password')}</h1>
        <p className="login-sub">{t('The default password only opens this page. Pick a new one for {name}.', { name: user?.name || t('this account') })}</p>
        <label>
          {t('New password')}
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus autoComplete="new-password" />
        </label>
        <label>
          {t('Again')}
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </label>
        {err && <div className="banner error" style={{ margin: 0 }}>{err}</div>}
        <button className="primary" disabled={busy || !pw}>{busy ? t('Saving…') : t('Save and continue')}</button>
      </form>
    </div>
  );
}

/** How the sign-in page is being used: the password, a mailed code, or choosing a new password with a mailed code. */
type Way = 'password' | 'code' | 'forgot';

export function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [mailed, setMailed] = useState('');
  const [sent, setSent] = useState(false);
  const [way, setWay] = useState<Way>('password');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Mailed codes are offered only when the server can send mail.
  const [mail, setMail] = useState(false);
  useEffect(() => { void call(routes.signInMethods).then((m) => setMail(m.mail)).catch(() => {}); }, []);
  // An invite link (/?invite=code) makes this the sign-up form.
  const invite = new URLSearchParams(window.location.search).get('invite');

  const go = (next: Way) => { setWay(next); setSent(false); setMailed(''); setCode(''); setNeedCode(false); setPassword(''); setAgain(''); setErr(null); setNote(null); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = username.trim();
    if (way === 'forgot' && sent) {
      if (password.length < 8) return setErr(t('Use 8 characters or more.'));
      if (password !== again) return setErr(t('The two passwords differ.'));
    }
    setBusy(true);
    setErr(null);
    try {
      if (way === 'password') {
        if (invite) {
          await register(invite, name, password);
          window.history.replaceState(null, '', window.location.pathname);
        }
        await signIn(name, password, needCode ? code.trim() : undefined);
      } else if (!sent) {
        await call(way === 'code' ? routes.mailLoginCode : routes.forgotPassword, { body: { username: name } });
        setSent(true);
        setNote(t('If that account has an email address, a code is on its way to it.'));
      } else if (way === 'code') {
        await signInWithMailCode(name, mailed.trim(), needCode ? code.trim() : undefined);
      } else {
        await call(routes.resetPassword, { body: { username: name, code: mailed.trim(), password } });
        go('password');
        setNote(t('Password changed. Log in with the new one.'));
      }
    } catch (e2) {
      // Two-step sign-in: the password (or mailed code) was right, now the code from the authenticator app.
      if (e2 instanceof ApiError && e2.code === 'code_required') setNeedCode(true);
      else setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const button = busy
    ? t('One moment…')
    : way === 'password' ? (invite ? t('Create account') : t('Log in'))
      : !sent ? t('Email me a code')
        : way === 'code' ? t('Log in') : t('Save new password');

  return (
    <div className="login">
      <form onSubmit={submit}>
        <div className="login-mark" aria-hidden="true">
          <LoginMark />
        </div>
        <h1>Slopify</h1>
        <p className="login-sub">
          {way === 'forgot' ? t('Choose a new password with a code sent to your email.')
            : way === 'code' ? t('Log in with a code sent to your email.')
              : t('Your library, on any speaker in the house.')}
        </p>
        <label>
          {invite ? t('Username') : t('Username or email')}
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus spellCheck="false" autoCapitalize="none" autoCorrect="off" autoComplete="username" disabled={way !== 'password' && sent} />
        </label>
        {way === 'password' && (
          <label>
            {t('Password')}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={invite ? 'new-password' : 'current-password'} />
          </label>
        )}
        {way === 'password' && mail && !invite && (
          <button type="button" className="login-link login-forgot" onClick={() => go('forgot')}>{t('Forgot password?')}</button>
        )}
        {way !== 'password' && sent && (
          <label>
            {t('Code from the email')}
            <input value={mailed} onChange={(e) => setMailed(e.target.value)} autoFocus inputMode="numeric" autoComplete="one-time-code" spellCheck="false" />
          </label>
        )}
        {way === 'forgot' && sent && (
          <>
            <label>
              {t('New password')}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <label>
              {t('Again')}
              <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
            </label>
          </>
        )}
        {needCode && (
          <label>
            {t('Code')}
            <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus inputMode="numeric" autoComplete="one-time-code" spellCheck="false" />
            <span className="login-hint">{t('From your authenticator app, or a recovery code.')}</span>
          </label>
        )}
        {note && <p className="login-hint">{note}</p>}
        {err && <div className="banner error" style={{ margin: 0 }}>{err}</div>}
        {invite && <p className="login-hint">{t('You have been invited. Pick a username and a password (8 characters or more).')}</p>}
        <button className="primary" disabled={busy || !username || (way !== 'password' && sent && !mailed)}>{button}</button>
        {way === 'password' && mail && !invite && (
          <button type="button" className="btn-secondary login-other" onClick={() => go('code')}>{t('Log in with an emailed code')}</button>
        )}
        {way !== 'password' && (
          <button type="button" className="login-link" onClick={() => go('password')}>{t('Back to password')}</button>
        )}
      </form>
    </div>
  );
}
