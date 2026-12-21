// The dashboard: running the server, for admins. One tab per kind of thing,
// and the tab is in the address (/dashboard/plugins).
import type { ReactElement } from 'react';
import { N_, t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { me } from '../state/auth.ts';
import { isMobile } from '../state/ui.ts';
import { LibraryTab } from './dashboard/Library.tsx';
import { Overview } from './dashboard/Overview.tsx';
import { Plugins } from './dashboard/Plugins.tsx';
import { Reports } from './dashboard/Reports.tsx';
import { SecurityTab } from './dashboard/Security.tsx';
import { Users } from './dashboard/Users.tsx';
import '../styles/dashboard.css';

const TABS: { id: string; label: string; page: (phone: boolean) => ReactElement }[] = [
  { id: 'overview', label: N_('Overview'), page: () => <Overview /> },
  { id: 'library', label: N_('Library'), page: () => <LibraryTab /> },
  { id: 'users', label: N_('Users'), page: (phone) => <Users phone={phone} /> },
  { id: 'plugins', label: N_('Plugins'), page: () => <Plugins /> },
  { id: 'security', label: N_('Security'), page: () => <SecurityTab /> },
  { id: 'reports', label: N_('Reports'), page: () => <Reports /> },
];

export function Dashboard({ tab }: { tab?: string }) {
  const admin = me.use((u) => u?.role === 'admin');
  const mobile = isMobile.use();
  const shown = TABS.find((x) => x.id === tab) ?? (tab ? undefined : TABS[0]);
  if (!admin || !shown) {
    return (
      <div className="content">
        <div className="empty">{t('Nothing here.')}</div>
      </div>
    );
  }
  return (
    <div className={`content ${mobile ? 'settings-phone' : ''}`}>
      <div className="pad settings dashboard">
        <h1 className="greeting">{t('Dashboard')}</h1>
        <div className="pills dash-tabs" role="tablist">
          {/* Going from tab to tab is one step in the history, not six. */}
          {TABS.map((x) => (
            <button key={x.id} role="tab" aria-selected={x === shown} className={`pill ${x === shown ? 'on' : ''}`} onClick={() => navigate(to.dashboard(x.id), { replace: !!tab })}>{t(x.label)}</button>
          ))}
        </div>
        {shown.page(mobile)}
      </div>
    </div>
  );
}
