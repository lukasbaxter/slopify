// Settings on a phone: a list of rows. A row either flips its setting, opens
// a sheet of options, or opens a page of its own with a back arrow.
import { type ReactElement, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { I } from '../../components/track/trackMenu.tsx';
import { ContextMenu, type MenuHeader, type MenuItem } from '../../components/ui/ContextMenu.tsx';
import { LANGUAGES, N_, t, userLanguage } from '../../lib/i18n.ts';
import { goBack, location, navigate, to } from '../../lib/router.ts';
import { DEFAULT_THEME, THEME_PRESETS, type Theme, themeEquals } from '../../lib/theme.ts';
import { me } from '../../state/auth.ts';
import { prefs } from '../../state/prefs.ts';
import { About } from './About.tsx';
import { EmailSection, PasswordSection } from './Account.tsx';
import { themeColors, useTheme } from './Appearance.tsx';
import { LogsDialog } from './Help.tsx';
import { CROSSFADES, QUALITIES, type QualityId, crossfadeLabel } from './Playback.tsx';
import { Scrobbling, scrobblingSummary, useScrobbling } from './Scrobbling.tsx';
import { Security } from './Security.tsx';
import { Shares } from './Shares.tsx';
import { Plugins } from './admin/Plugins.tsx';
import { Server } from './admin/Server.tsx';
import { Library, Tasks } from './admin/Tasks.tsx';
import { Users } from './admin/Users.tsx';
import { Chev, SetRow, savePrefs } from './parts.tsx';

// The pages behind a row, by the name the address gives them.
const PAGES: Record<string, { title: string; admin?: boolean; page: () => ReactElement }> = {
  scrobbling: { title: N_('Scrobbling'), page: () => <Scrobbling phone /> },
  account: { title: N_('Email and password'), page: () => <><EmailSection /><PasswordSection /></> },
  security: { title: N_('Sign-in and security'), page: () => <Security /> },
  shares: { title: N_('Shared links'), page: () => <Shares /> },
  plugins: { title: N_('Plugins'), admin: true, page: () => <Plugins /> },
  server: { title: N_('Server'), admin: true, page: () => <Server /> },
};
// A section that has no page of its own on a phone opens the page it is on.
const PAGE_OF: Record<string, string> = {
  email: 'account', password: 'account', 'two-step': 'security', passkeys: 'security', devices: 'security', 'quick-connect': 'security',
  connection: 'server', blocked: 'server', audit: 'server', reports: 'server',
};
const open = (page: string) => navigate(`/settings/${page}`);

type Sheet = { x: number; y: number; kind: 'quality' | 'phoneQuality' | 'crossfade' | 'language' | 'theme' };

function SubPage({ name }: { name: string }) {
  const def = PAGES[name]!;
  // Opened straight from a link there is nothing to go back to: the list then.
  const back = () => (location.get().index > 0 ? goBack() : navigate(to.settings(), { replace: true }));
  return (
    <div className="content settings-phone sub">
      <div className="settings-nav">
        <button onClick={back} aria-label={t('Back')}><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M15.957 2.793a1 1 0 0 1 0 1.414L8.164 12l7.793 7.793a1 1 0 1 1-1.414 1.414L5.336 12l9.207-9.207a1 1 0 0 1 1.414 0z" /></svg></button>
        <b>{t(def.title)}</b>
      </div>
      {name === 'scrobbling' ? def.page() : <div className="pad settings">{def.page()}</div>}
    </div>
  );
}

function sheetOf(kind: Sheet['kind'], theme: Theme): { header: MenuHeader; items: MenuItem[] } {
  const p = prefs.get();
  const check = (on: boolean) => (on ? I.check : undefined);
  const quality = (key: 'quality' | 'phoneQuality', fallback: QualityId) =>
    QUALITIES.map((q) => ({ key: q.id, label: t(q.label), icon: check(q.id === (p[key] || fallback)), onClick: () => savePrefs({ [key]: q.id }) }));
  switch (kind) {
    case 'language':
      return {
        header: { icon: I.gear, title: t('Language'), sub: t('Saved to your account. Automatic follows the server, then this device.') },
        items: [['', t('Automatic')] as [string, string], ...LANGUAGES].map(([k, label]) => ({ key: `l${k}`, label, icon: check(userLanguage() === k), onClick: () => savePrefs({ language: k }) })),
      };
    case 'crossfade':
      return {
        header: { icon: I.play, title: t('Crossfade'), sub: t('Songs that end by themselves fade into the next. Albums played in order stay gapless.') },
        items: CROSSFADES.map((sec) => ({ key: `x${sec}`, label: crossfadeLabel(sec), icon: check((Number(p.crossfade) || 0) === sec), onClick: () => savePrefs({ crossfade: sec }) })),
      };
    case 'phoneQuality':
      return { header: { icon: I.play, title: t('Streaming quality on phones'), sub: t('Applies from the next track on every phone signed in as you.') }, items: quality('phoneQuality', 'high') };
    case 'quality':
      return { header: { icon: I.play, title: t('Streaming quality elsewhere'), sub: t('Desktop and tablet. Applies from the next track. Speakers always get the original file.') }, items: quality('quality', 'original') };
    default:
      return {
        header: { icon: I.photo, title: t('Theme'), sub: t('Applied to every Slopify you have open, instantly.') },
        items: THEME_PRESETS.map((preset) => ({
          key: preset.name, label: t(preset.name), onClick: () => savePrefs({ theme: preset.theme }),
          icon: themeEquals(preset.theme, theme) ? I.check : <span className="theme-dot" style={{ background: preset.theme.accent }} />,
        })),
      };
  }
}

function MainPage() {
  const user = me.use();
  const p = prefs.use();
  const theme = useTheme();
  const { value: scrobbling } = useScrobbling();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [hexOpen, setHexOpen] = useState<keyof Theme | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const picture = artUrl(user?.avatar, 160);
  const label = (id: unknown, fallback: QualityId) => t((QUALITIES.find((q) => q.id === (id || fallback)) ?? QUALITIES[0]!).label);
  const preset = THEME_PRESETS.find((x) => themeEquals(x.theme, theme));
  const sheetAt = (kind: Sheet['kind']) => (e: React.MouseEvent<HTMLButtonElement>) => { const r = e.currentTarget.getBoundingClientRect(); setSheet({ x: r.left, y: r.bottom, kind }); };
  return (
    <div className="content settings-phone">
      <div className="pad settings">
        <button className="setrow profile" onClick={() => navigate(to.profile())}>
          <span className="setrow-avatar">
            {picture && <img key={picture} src={picture} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
            <span>{(user?.name || '?').slice(0, 1).toUpperCase()}</span>
          </span>
          <span className="setrow-text"><b>{user?.name}</b><small>{t('View profile')}</small></span>
          <Chev />
        </button>

        <h2>{t('Playback')}</h2>
        <SetRow title={t('Streaming quality on phones')} sub={label(p.phoneQuality, 'high')} onClick={sheetAt('phoneQuality')} />
        <SetRow title={t('Streaming quality elsewhere')} sub={label(p.quality, 'original')} onClick={sheetAt('quality')} />
        <SetRow title={t('Normalize volume')} sub={p.normalize === false ? t('Off') : t('On: every song at the same loudness')} chev={false} onClick={() => savePrefs({ normalize: p.normalize === false })} />
        <SetRow title={t('Crossfade')} sub={t('{value}. Not on iPhone yet', { value: crossfadeLabel(p.crossfade) })} onClick={sheetAt('crossfade')} />
        <SetRow title={t('Gapless playback')} sub={p.gapless === false ? t('Off. Not on iPhone yet') : t('On. Not on iPhone yet')} chev={false} onClick={() => savePrefs({ gapless: p.gapless === false })} />

        <h2>{t('Scrobbling')}</h2>
        <SetRow title={t('Scrobbling')} sub={scrobblingSummary(scrobbling)} onClick={() => open('scrobbling')} />

        <h2>{t('Language')}</h2>
        <SetRow title={t('Language')} sub={LANGUAGES.find(([k]) => k === userLanguage())?.[1] || t('Automatic')} onClick={sheetAt('language')} />

        <h2>{t('Appearance')}</h2>
        <SetRow title={t('Theme')} sub={preset ? t(preset.name) : t('Custom')} onClick={sheetAt('theme')} />
        {themeColors().map(([k, name, hint]) => (
          <label key={k} className={`setrow color ${hexOpen === k ? 'open' : ''}`} onClick={() => setHexOpen(k)}>
            <input type="color" value={theme[k]} onChange={(e) => savePrefs({ theme: { ...theme, [k]: e.target.value } })} />
            <span className="setrow-text"><b>{name}</b><small>{hexOpen === k ? theme[k] : hint}</small></span>
            <Chev />
          </label>
        ))}
        <SetRow title={t('Reset to default')} chev={false} onClick={() => savePrefs({ theme: DEFAULT_THEME })} disabled={themeEquals(theme, DEFAULT_THEME)} />
        <p className="settings-caption">{t('Saved to your account and applied to every Slopify you have open.')}</p>

        <h2>{t('Account')}</h2>
        <SetRow title={t(PAGES.account!.title)} sub={user?.email || t('No address yet.')} onClick={() => open('account')} />
        <SetRow title={t(PAGES.security!.title)} sub={user?.twoStep ? t('Two-step sign-in is on') : t('Two-step sign-in is off')} onClick={() => open('security')} />
        <SetRow title={t(PAGES.shares!.title)} sub={t('The links you made, and when they end')} onClick={() => open('shares')} />

        {user?.role === 'admin' && (
          <>
            <Library />
            <Tasks />
            <Users phone />
            <h2>{t('Server')}</h2>
            <SetRow title={t('Plugins')} sub={t('Lyrics, covers, artist pictures, mail')} onClick={() => open('plugins')} />
            <SetRow title={t('Server')} sub={t('Addresses, blocked addresses, activity, reports')} onClick={() => open('server')} />
          </>
        )}

        <h2>{t('Help')}</h2>
        <SetRow title={t('Logs')} sub={t('See what the app logged, report a problem')} onClick={() => setLogsOpen(true)} />
        {logsOpen && <LogsDialog onClose={() => setLogsOpen(false)} />}
        <About phone />

        {sheet && <ContextMenu x={sheet.x} y={sheet.y} onClose={() => setSheet(null)} {...sheetOf(sheet.kind, theme)} />}
      </div>
    </div>
  );
}

export function PhoneSettings({ section }: { section?: string }) {
  const admin = me.use((u) => u?.role === 'admin');
  const name = section && (PAGES[section] ? section : PAGE_OF[section]);
  const def = name ? PAGES[name] : undefined;
  return name && def && (!def.admin || admin) ? <SubPage name={name} /> : <MainPage />;
}
