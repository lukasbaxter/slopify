// What this server is and how it is reached.
import type { ReactNode } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { Hint, Section, useLoad, useRun } from '../settings/parts.tsx';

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
      {check && !check.warnings.length && <div className="settings-hint logs-sent">{t('Healthy')}</div>}
      <div className="settings-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(t('Could not check'), reload)}>{t('Check again')}</button>
      </div>
    </Section>
  );
}

export function Overview() {
  return (
    <>
      <ServerInfo />
      <ConnectionCheck />
    </>
  );
}
