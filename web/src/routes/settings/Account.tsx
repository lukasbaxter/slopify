// The account itself: its picture, its email address and its password.
import { type FormEvent, useState } from 'react';
import { artUrl, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { me } from '../../state/auth.ts';
import { notify } from '../../state/ui.ts';
import { AvatarInput, Field, Hint, Section, useRun } from './parts.tsx';

export function ProfileSection() {
  const user = me.use();
  const { busy, run } = useRun();
  const picture = artUrl(user?.avatar, 320);
  const [renaming, setRenaming] = useState<string | null>(null);
  const rename = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not change the name'), async () => {
      me.set(await call(routes.rename, { body: { name: (renaming ?? '').trim() } }));
      setRenaming(null);
    }, t('Name changed'));
  };
  return (
    <Section id="account" title={t('Profile')}>
      <div className="settings-row">
        <label className="settings-avatar" title={t('Choose photo')}>
          {picture && <img key={picture} src={picture} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />}
          <span>{t('Choose photo')}</span>
          <AvatarInput />
        </label>
        <div>
          <div className="settings-name">{user?.name}</div>
          {renaming === null ? (
            <button type="button" className="btn-secondary" style={{ margin: '8px 0 12px' }} onClick={() => setRenaming(user?.name ?? '')}>{t('Change name')}</button>
          ) : (
            <form className="lb-form" style={{ margin: '8px 0 12px' }} onSubmit={rename}>
              <Field label={t('Name')} hint={t('What you sign in with and what others see. No spaces or / \\ @ :')}>
                <input className="settings-input" value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus maxLength={64} autoComplete="username" autoCapitalize="none" spellCheck="false" />
              </Field>
              <div className="settings-actions">
                <button type="submit" className="primary" disabled={busy || !renaming.trim() || renaming.trim() === user?.name}>{t('Save')}</button>
                <button type="button" className="btn-secondary" onClick={() => setRenaming(null)}>{t('Cancel')}</button>
              </div>
            </form>
          )}
          <div className="settings-hint">{t('Profile picture is stored on your account and shows on every device.')}</div>
          {user?.avatar && (
            <button type="button" className="btn-secondary" style={{ marginTop: 12 }} disabled={busy}
              onClick={() => void run(t('Could not remove the photo'), async () => me.set(await call(routes.removeAvatar)), t('Profile picture removed'))}>{t('Remove photo')}</button>
          )}
        </div>
      </div>
    </Section>
  );
}

export function EmailSection() {
  const user = me.use();
  const { busy, run } = useRun();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [code, setCode] = useState('');

  const send = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not change the email address'), async () => {
      const r = await call(routes.setEmail, { body: { email: email.trim(), password } });
      setPending(r.pending);
      setPassword('');
    });
  };
  const confirm = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not confirm the email address'), async () => {
      me.set(await call(routes.confirmEmail, { body: { code: code.trim() } }));
      setPending(null); setCode(''); setEmail('');
    }, t('Email address saved'));
  };
  const remove = () => void run(t('Could not remove the email address'), async () => {
    await call(routes.setEmail, { body: { email: null, password } });
    me.set(await call(routes.me));
    setPassword('');
  }, t('Email address removed'));

  return (
    <Section id="email" title={t('Email')}>
      <Hint gap>
        {user?.email ? t('Your address is {email}.', { email: user.email }) : t('No address yet.')}{' '}
        {t('It signs in like your name does, and is where codes are mailed when you forget your password.')}
      </Hint>
      {pending ? (
        <form className="lb-form" onSubmit={confirm}>
          <Field label={t('Code')} hint={t('Mailed to {email}. Your address changes once the code is confirmed.', { email: pending })}>
            <input className="settings-input" value={code} onChange={(e) => setCode(e.target.value)} autoFocus inputMode="numeric" autoComplete="one-time-code" spellCheck="false" />
          </Field>
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || code.trim().length < 6}>{t('Confirm')}</button>
            <button type="button" className="btn-secondary" onClick={() => { setPending(null); setCode(''); }}>{t('Cancel')}</button>
          </div>
        </form>
      ) : (
        <form className="lb-form" onSubmit={send}>
          <Field label={user?.email ? t('New email address') : t('Email address')}>
            <input className="settings-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} spellCheck="false" autoCapitalize="none" autoComplete="email" placeholder="name@example.com" />
          </Field>
          <Field label={t('Password')} style={{ marginTop: 10 }}>
            <input className="settings-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || !email.trim() || !password}>{t('Send code')}</button>
            {user?.email && <button type="button" className="btn-secondary" disabled={busy || !password} onClick={remove}>{t('Remove address')}</button>}
          </div>
        </form>
      )}
    </Section>
  );
}

export function PasswordSection() {
  const { busy, run } = useRun();
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pw.length < 8) return notify(t('Use 8 characters or more.'));
    if (pw !== again) return notify(t('The two passwords differ.'));
    void run(t('Could not change the password'), async () => {
      await call(routes.changePassword, { body: { current, password: pw } });
      setCurrent(''); setPw(''); setAgain('');
    }, t('Password changed'));
  };
  return (
    <Section id="password" title={t('Password')}>
      <form className="lb-form" onSubmit={submit}>
        <Field label={t('Current password')}>
          <input className="settings-input" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </Field>
        <Field label={t('New password')} style={{ marginTop: 10 }}>
          <input className="settings-input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label={t('Again')} style={{ marginTop: 10 }}>
          <input className="settings-input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </Field>
        <div className="settings-actions">
          <button type="submit" className="primary" disabled={busy || !current || !pw || !again}>{t('Change password')}</button>
          <span className="settings-hint" style={{ margin: 0 }}>{t('Every other device is signed out.')}</span>
        </div>
      </form>
    </Section>
  );
}
