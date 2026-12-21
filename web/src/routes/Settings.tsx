// Settings: one page of sections. The address can name one of them
// (/settings/passkeys) and the page opens there; on a phone the longer ones
// are pages of their own behind a row.
import { useEffect } from 'react';
import { t } from '../lib/i18n.ts';
import { me } from '../state/auth.ts';
import { isMobile } from '../state/ui.ts';
import { About } from './settings/About.tsx';
import { EmailSection, PasswordSection, ProfileSection } from './settings/Account.tsx';
import { Appearance } from './settings/Appearance.tsx';
import { Help } from './settings/Help.tsx';
import { Language } from './settings/Language.tsx';
import { PhoneSettings } from './settings/Phone.tsx';
import { Playback } from './settings/Playback.tsx';
import { Scrobbling } from './settings/Scrobbling.tsx';
import { Security } from './settings/Security.tsx';
import { Shares } from './settings/Shares.tsx';
import { Plugins } from './settings/admin/Plugins.tsx';
import { Server } from './settings/admin/Server.tsx';
import { Library, Tasks } from './settings/admin/Tasks.tsx';
import { Users } from './settings/admin/Users.tsx';

/** The address of one section of Settings. */
export const settingsPath = (section?: string) => (section ? `/settings/${section}` : '/settings');

// Names an address may use for a group of sections: it opens at the group's first.
const FIRST_OF: Record<string, string> = { profile: 'account', security: 'two-step', accounts: 'users' };

function DesktopSettings({ section, admin }: { section?: string; admin: boolean }) {
  // Sections that read from the server grow once they have, so the one asked
  // for is brought into view again a moment later.
  useEffect(() => {
    if (!section) return undefined;
    const show = () => document.getElementById(`settings-${FIRST_OF[section] ?? section}`)?.scrollIntoView({ block: 'start' });
    show();
    const timers = [300, 1000].map((ms) => setTimeout(show, ms));
    return () => timers.forEach(clearTimeout);
  }, [section]);
  return (
    <div className="content">
      <div className="pad settings">
        <h1 className="greeting">{t('Settings')}</h1>
        <ProfileSection />
        <Playback />
        <Scrobbling />
        <Language />
        <Appearance />
        <EmailSection />
        <PasswordSection />
        <Security />
        <Shares />
        {admin && (
          <>
            <Library />
            <Tasks />
            <Users />
            <Plugins />
            <Server />
          </>
        )}
        <Help />
        <About />
      </div>
    </div>
  );
}

export function Settings({ section }: { section?: string }) {
  const mobile = isMobile.use();
  const user = me.use();
  if (!user) return null;
  return mobile ? <PhoneSettings section={section} /> : <DesktopSettings section={section} admin={user.role === 'admin'} />;
}
