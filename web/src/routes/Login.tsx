import { type FormEvent, useState } from 'react';
import { ApiError, call, routes } from '../api/client.ts';
import { LoginMark } from '../components/shell/icons.tsx';
import { t } from '../lib/i18n.ts';
import { me, refreshMe, register, signIn } from '../state/auth.ts';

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

export function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // An invite link (/?invite=code) makes this the sign-up form.
  const invite = new URLSearchParams(window.location.search).get('invite');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (invite) {
        await register(invite, username.trim(), password);
        window.history.replaceState(null, '', window.location.pathname);
      }
      await signIn(username.trim(), password, needCode ? code.trim() : undefined);
    } catch (e2) {
      // Two-step sign-in: the password was right, now the code from the authenticator app.
      if (e2 instanceof ApiError && e2.code === 'code_required') setNeedCode(true);
      else setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form onSubmit={submit}>
        <div className="login-mark" aria-hidden="true">
          <LoginMark />
        </div>
        <h1>Slopify</h1>
        <p className="login-sub">{t('Your library, on any speaker in the house.')}</p>
        <label>
          {invite ? t('Username') : t('Username or email')}
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus spellCheck="false" autoCapitalize="none" autoCorrect="off" autoComplete="username" />
        </label>
        <label>
          {t('Password')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={invite ? 'new-password' : 'current-password'} />
        </label>
        {needCode && (
          <label>
            {t('Code')}
            <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus inputMode="numeric" autoComplete="one-time-code" spellCheck="false" />
            <span className="login-hint">{t('From your authenticator app, or a recovery code.')}</span>
          </label>
        )}
        {err && <div className="banner error" style={{ margin: 0 }}>{err}</div>}
        {invite && <p className="login-hint">{t('You have been invited. Pick a username and a password (8 characters or more).')}</p>}
        <button className="primary" disabled={busy || !username}>
          {busy ? (invite ? t('Creating account…') : t('Logging in…')) : invite ? t('Create account') : t('Log in')}
        </button>
      </form>
    </div>
  );
}
