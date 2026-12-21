// Where the account is signed in.
import type { DeviceKind } from '@slopify/contract';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { Hint, Section, ago, useLoad, useRun } from './parts.tsx';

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
