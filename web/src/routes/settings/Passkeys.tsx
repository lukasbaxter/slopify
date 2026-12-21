// Passkeys: signing in with the device's fingerprint, face or PIN, no password.
import { type FormEvent, useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { deviceName } from '../../state/auth.ts';
import { Field, Hint, Section, ago, day, useLoad, useRun } from './parts.tsx';

// The server speaks WebAuthn's JSON form: every binary field is base64url text.
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function makePasskey(o: Answer<typeof routes.passkeyRegisterOptions>) {
  const made = (await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: bytes(o.challenge),
      user: { ...o.user, id: bytes(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((c) => ({ type: c.type, id: bytes(c.id), transports: c.transports as AuthenticatorTransport[] })),
    },
  })) as PublicKeyCredential | null;
  if (!made) throw new Error(t('No passkey was made'));
  const r = made.response as AuthenticatorAttestationResponse;
  return { response: { clientDataJSON: text(r.clientDataJSON), attestationObject: text(r.attestationObject), transports: r.getTransports?.() } };
}

export function Passkeys() {
  const { value: keys, reload } = useLoad(() => call(routes.passkeys));
  const { busy, run } = useRun();
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const supported = typeof window.PublicKeyCredential !== 'undefined';

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not add the passkey'), async () => {
      const options = await call(routes.passkeyRegisterOptions, { body: { password } });
      const credential = await makePasskey(options);
      await call(routes.passkeyRegister, { body: { credential, name: name.trim() || deviceName() } });
      setPassword(''); setName('');
      await reload();
    }, t('Passkey added'));
  };
  const rename = (id: string, before: string) => {
    const next = window.prompt(t('Name for this passkey'), before)?.trim();
    if (next && next !== before) void run(t('Could not rename the passkey'), async () => { await call(routes.renamePasskey, { params: { id }, body: { name: next } }); await reload(); });
  };
  const remove = (id: string, label: string) => {
    if (window.confirm(t('Remove the passkey "{name}"? It will no longer sign in.', { name: label }))) void run(t('Could not remove'), async () => { await call(routes.removePasskey, { params: { id } }); await reload(); }, t('Passkey removed'));
  };

  return (
    <Section id="passkeys" title={t('Passkeys')}>
      <Hint gap>{t('A passkey signs you in with this device’s fingerprint, face or PIN: no password and no code.')}</Hint>
      {!!keys?.length && (
        <ul className="admin-list">
          {keys.map((k) => (
            <li key={k.id}>
              <b>{k.name}</b>
              <span>{t('added {date}', { date: day(k.createdAt) })} · {k.lastUsedAt ? t('last used {when}', { when: ago(k.lastUsedAt) }) : t('never used')}</span>
              <span className="admin-list-actions">
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => rename(k.id, k.name)}>{t('Rename')}</button>
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => remove(k.id, k.name)}>{t('Remove')}</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <form className="lb-form" onSubmit={add}>
          <Field label={t('Name')}>
            <input className="settings-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={deviceName()} spellCheck="false" />
          </Field>
          <Field label={t('Password')} style={{ marginTop: 10 }}>
            <input className="settings-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || !password}>{t('Add a passkey')}</button>
          </div>
        </form>
      ) : <Hint>{t('This browser cannot make passkeys.')}</Hint>}
    </Section>
  );
}
