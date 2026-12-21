// What this server is, how it is reached, and who it has shut out.
import type { ReactNode } from 'react';
import { call, routes } from '../../../api/client.ts';
import { t } from '../../../lib/i18n.ts';
import { Hint, Section, ago, useLoad, useRun } from '../parts.tsx';
import { Audit, Reports } from './Activity.tsx';

const Row = ({ label, value }: { label: string; value: ReactNode }) => <div className="admin-stat"><span>{label}</span><b>{value}</b></div>;

function ServerInfo() {
  const { value: info } = useLoad(() => call(routes.server));
  const { value: can } = useLoad(() => call(routes.capabilities));
  const { value: addresses } = useLoad(() => call(routes.addresses));
  return (
    <Section id="server" title={t('Server')} admin>
      {(info || addresses) && (
        <div className="admin-stats">
          {info && <Row label={t('Name')} value={info.name} />}
          {info && <Row label={t('Version')} value={can ? t('{version} (API {api})', { version: info.version, api: can.apiVersion }) : info.version} />}
          {info && <Row label={t('Server id')} value={info.id} />}
          {addresses && <Row label={t('Home network address')} value={addresses.lan ?? t('not known')} />}
          {addresses && <Row label={t('Outside addresses')} value={addresses.public.length ? addresses.public.join(', ') : t('none set')} />}
          {can && !!can.features.length && <Row label={t('Features')} value={can.features.join(', ')} />}
        </div>
      )}
    </Section>
  );
}

function ConnectionCheck() {
  const { value: check, error, reload } = useLoad(() => call(routes.connectionCheck));
  const { busy, run } = useRun();
  const headers = Object.entries(check?.headers || {});
  return (
    <Section id="connection" title={t('Connection check')} admin>
      <Hint gap>{t('How this page’s request reached the server. Useful when setting up a reverse proxy: the server must see who is really calling, or blocking after failed sign-ins shuts out everyone at once.')}</Hint>
      {error && <Hint>{t('Could not reach the server: {error}', { error })}</Hint>}
      {check && (
        <div className="admin-stats">
          <Row label={t('Connection from')} value={check.peer ?? t('not known')} />
          <Row label={t('You are taken to be')} value={check.client ?? t('not known')} />
          <Row label={t('Encrypted (https)')} value={check.https ? t('Yes') : t('No')} />
          {headers.map(([k, v]) => <Row key={k} label={k} value={v} />)}
        </div>
      )}
      {check?.warnings.map((w) => <div key={w.code} className="settings-hint logs-error">{w.message}</div>)}
      {check && !check.warnings.length && <div className="settings-hint logs-sent">{t('Nothing looks wrong.')}</div>}
      <div className="settings-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(t('Could not check'), reload)}>{t('Check again')}</button>
      </div>
    </Section>
  );
}

function Blocked() {
  const { value: list, reload } = useLoad(() => call(routes.blockedAddresses));
  const { busy, run } = useRun();
  return (
    <Section id="blocked" title={t('Blocked addresses')} admin>
      <Hint gap>{t('An address that fails to sign in too many times is answered nothing from then on. Lift a block here.')}</Hint>
      {list && !list.length && <Hint>{t('No address is blocked.')}</Hint>}
      {!!list?.length && (
        <ul className="admin-list">
          {list.map((b) => (
            <li key={b.address}>
              <b>{b.address}</b>
              <span>{t('blocked {when}', { when: ago(b.blockedAt) })}{b.reason ? ` · ${b.reason}` : ''}</span>
              <span className="admin-list-actions">
                <button type="button" className="btn-secondary" disabled={busy}
                  onClick={() => void run(t('Could not unblock'), async () => { await call(routes.unblockAddress, { params: { address: b.address } }); await reload(); }, t('{address} unblocked', { address: b.address }))}>{t('Unblock')}</button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function Server() {
  return (
    <>
      <ServerInfo />
      <ConnectionCheck />
      <Blocked />
      <Audit />
      <Reports />
    </>
  );
}
