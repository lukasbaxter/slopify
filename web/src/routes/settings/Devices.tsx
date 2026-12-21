// Where the account is signed in, and letting a new device in by its six digits.
import type { DeviceKind } from '@slopify/contract';
import { type FormEvent, useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { Field, Hint, Section, ago, useLoad, useRun } from './parts.tsx';

export const kindName = (kind: DeviceKind) => ({
  web: t('Web browser'), phone: t('Phone'), desktop: t('Desktop app'), tv: t('TV'), service: t('Service'), household: t('Home controller'),
})[kind];

export function Devices() {
  const { value: list, reload } = useLoad(() => call(routes.devices));
  const { busy, run } = useRun();
  const others = (list || []).filter((d) => !d.current).length;
  return (
    <Section id="devices" title={t('Devices')}>
      <Hint gap>{t('Where this account is signed in.')}</Hint>
      {list && (
        <ul className="admin-list">
          {list.map((d) => (
            <li key={d.id}>
              <b>{d.current ? t('{name} (this device)', { name: d.name || kindName(d.kind) }) : d.name || kindName(d.kind)}</b>
              <span>{kindName(d.kind)} · {t('last seen {when}', { when: ago(d.lastSeenAt) })}{d.expiresAt === null ? ` · ${t('never expires')}` : ''}</span>
              {!d.current && (
                <span className="admin-list-actions">
                  <button type="button" className="btn-secondary" disabled={busy}
                    onClick={() => void run(t('Could not sign it out'), async () => { await call(routes.revokeDevice, { params: { id: d.id } }); await reload(); }, t('{name} signed out', { name: d.name || kindName(d.kind) }))}>{t('Sign out')}</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="settings-actions">
        <button type="button" className="btn-secondary" disabled={busy || !others}
          onClick={() => { if (window.confirm(t('Sign out everywhere except here?'))) void run(t('Could not sign out'), async () => { await call(routes.revokeOtherDevices); await reload(); }, t('Signed out everywhere else')); }}>{t('Sign out everywhere else')}</button>
      </div>
    </Section>
  );
}

export function QuickConnect() {
  const { busy, run } = useRun();
  const [code, setCode] = useState('');
  const [found, setFound] = useState<(Answer<typeof routes.lookQuickConnect> & { code: string }) | null>(null);
  const digits = code.replace(/\D/g, '');
  const look = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not find that code'), async () => setFound({ ...(await call(routes.lookQuickConnect, { params: { code: digits } })), code: digits }));
  };
  const approve = () => void run(t('Could not let it in'), async () => {
    if (!found) return;
    await call(routes.approveQuickConnect, { params: { code: found.code } });
    setFound(null); setCode('');
  }, t('{name} is signed in', { name: found?.device || t('The device') }));
  return (
    <Section id="quick-connect" title={t('Quick connect')}>
      <Hint gap>{t('A TV or another device shows six digits when it asks to be let in. Type them here to sign it in to your account, no password needed there.')}</Hint>
      {found ? (
        <>
          <Hint gap>{t('{device} ({kind}), calling from {address}. Let it in?', { device: found.device || t('A device'), kind: kindName(found.kind), address: found.address })}</Hint>
          <div className="settings-actions">
            <button type="button" className="primary" disabled={busy} onClick={approve}>{t('Let it in')}</button>
            <button type="button" className="btn-secondary" onClick={() => setFound(null)}>{t('Cancel')}</button>
          </div>
        </>
      ) : (
        <form className="lb-form" onSubmit={look}>
          <Field label={t('Code')}>
            <input className="settings-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={12} placeholder="000000" spellCheck="false" autoComplete="off" />
          </Field>
          <div className="settings-actions">
            <button type="submit" className="primary" disabled={busy || digits.length < 6}>{t('Continue')}</button>
          </div>
        </form>
      )}
    </Section>
  );
}
