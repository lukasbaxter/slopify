// The frame around every page: who is signed in, then the top bar, the
// library rail, the page for the current address, the right panel and the
// player bar. What each of those shows lives in its own file and its own
// store; this only puts them next to each other.
import { type CSSProperties, useEffect, useState } from 'react';
import { artUrl } from './api/client.ts';
import { FullScreen } from './components/nowplaying/FullScreen.tsx';
import { RightPanel } from './components/nowplaying/RightPanel.tsx';
import { PlayerBar } from './components/shell/PlayerBar.tsx';
import { Sidebar } from './components/shell/Sidebar.tsx';
import { GEAR, MenuIco, TabHome, TabLib, TabSearch } from './components/shell/icons.tsx';
import { useColumns } from './components/shell/useColumns.ts';
import { Dialogs } from './components/ui/Dialogs.tsx';
import { N_, t } from './lib/i18n.ts';
import { goBack, goForward, matchPath, navigate, to, useLocation } from './lib/router.ts';
import { startMediaSession } from './player/mediaSession.ts';
import { startOutput } from './player/output.ts';
import { Page } from './routes/index.tsx';
import { ChangePassword, Login } from './routes/Login.tsx';
import { Share } from './routes/Share.tsx';
import { me, restore, signOut } from './state/auth.ts';
import { loadYourLibrary } from './state/library.ts';
import { loadLikes } from './state/likes.ts';
import { loadPrefs } from './state/prefs.ts';
import { connect, disconnect, loadSession } from './state/session.ts';
import { fullScreen, isMobile, panel, toast, toastWrong } from './state/ui.ts';

export function App() {
  // A share link (/share/<token>) is for someone who is not signed in: it shows by itself.
  const shared = /^\/share\/([^/]+)/.exec(window.location.pathname);
  if (shared) return <Share token={shared[1]!} />;
  return <Account />;
}

function Account() {
  const user = me.use();
  useEffect(() => { void restore(); }, []);

  // Signed in: read what every page needs, open the live connection, start following the session.
  const userId = user?.id;
  const ready = !!user && !user.mustChangePassword;
  useEffect(() => {
    if (!ready) return;
    void loadSession().catch(() => {});
    void loadLikes().catch(() => {});
    void loadYourLibrary().catch(() => {});
    void loadPrefs().catch(() => {});
    void connect();
    const stop = startOutput();
    const stopMediaKeys = startMediaSession();
    return () => { stopMediaKeys(); stop(); disconnect(); };
  }, [userId, ready]);

  if (user === undefined) return <div className="boot">{t('Starting Slopify...')}</div>;
  if (user === null) return <Login />;
  if (user.mustChangePassword) return <ChangePassword />;
  return <Shell />;
}

function Shell() {
  const user = me.use()!;
  const loc = useLocation();
  const mobile = isMobile.use();
  const openPanel = panel.use();
  const full = fullScreen.use();
  const message = toast.use();
  const wrong = toastWrong.use();
  const [appMenu, setAppMenu] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const { cols, resizing, collapsed, onRailDown, onPanelDown, onRailDouble } = useColumns({ panelOpen: !!openPanel, mobile });

  // Menus close on a click anywhere else, and on Escape.
  useEffect(() => {
    if (!appMenu && !userMenu) return;
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest('.avatarwrap, .appmenuwrap')) { setAppMenu(false); setUserMenu(false); } };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAppMenu(false); setUserMenu(false); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [appMenu, userMenu]);

  // Phone: three root tabs (Home, Search, Your Library); anything else is a detail page with a back chevron.
  const mobileLib = mobile && loc.path === '/library';
  const view = loc.path === '/search' ? 'search' : 'home';
  const root = loc.path === '/' || loc.path === '/search' || loc.path === '/library';
  const mobileDetail = mobile && !root;
  const mobileTab = mobileLib ? 'library' : view;
  const mobileTitle = mobileLib ? t('Your Library') : view === 'search' ? t('Search') : '';
  const go = (path: string) => { setAppMenu(false); setUserMenu(false); navigate(path); };
  const avatar = artUrl(user.avatar, 160);
  const face = avatar ? <img src={avatar} alt="" /> : user.name.slice(0, 1).toUpperCase();

  return (
    <div className={`app ${mobile ? 'mobile' : ''} ${mobileDetail ? 'mobile-detail' : ''} ${mobile ? (mobileLib ? 'tab-library' : mobileDetail ? 'tab-detail' : `tab-${view}`) : ''}`}>
      {mobileDetail && (
        <div className="mobile-topbar" style={{ '--topbar': 0, '--topbar-bg': 'transparent' } as CSSProperties}>
          <button className="mobile-back" onClick={goBack} title={t('Go back')} aria-label={t('Go back')}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M15.957 2.793a1 1 0 0 1 0 1.414L8.164 12l7.793 7.793a1 1 0 1 1-1.414 1.414L5.336 12l9.207-9.207a1 1 0 0 1 1.414 0z" /></svg>
          </button>
          <div className="mobile-topbar-title" />
        </div>
      )}
      <header className="navbar">
        {/* App menu (the three dots at the top-left), then history arrows. */}
        <div className="appmenuwrap">
          <button className="appmenu-btn" onClick={() => setAppMenu((v) => !v)} title={t('Menu')} aria-label={t('Menu')}>
            <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor"><circle cx="2.25" cy="8" r="2" /><circle cx="8" cy="8" r="2" /><circle cx="13.75" cy="8" r="2" /></svg>
          </button>
          {appMenu && (
            <div className="avatarmenu appmenu">
              <button onClick={() => go(to.home())}>{t('Home')}</button>
              <button onClick={() => go(to.search())}>{t('Search')}</button>
              <div className="ctxmenu-sep" />
              <button onClick={() => go(to.profile())}>{t('Profile')}</button>
              <button onClick={() => go(to.history())}>{t('History')}</button>
              <button onClick={() => go(to.settings())}>{t('Settings')}</button>
              {user.role === 'admin' && <button onClick={() => go(to.dashboard())}>{t('Dashboard')}</button>}
              <button onClick={() => go(to.quickConnect())}>{t('Quick Connect')}</button>
              <div className="ctxmenu-sep" />
              <button onClick={() => window.location.reload()}>{t('Reload')}</button>
              <button onClick={() => void signOut()}>{t('Log out')}</button>
            </div>
          )}
        </div>
        {mobile && <div className="mobile-title">{mobileTitle}</div>}
        <div className="navarrows">
          <button className="navarrow" onClick={goBack} disabled={loc.index <= 0} title={t('Go back')}>
            <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10.5 1.5 4 8l6.5 6.5" /></svg>
          </button>
          <button className="navarrow" onClick={goForward} disabled={loc.index >= loc.max} title={t('Go forward')}>
            <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m5.5 1.5 6.5 6.5-6.5 6.5" /></svg>
          </button>
        </div>
        <div className="navbar-right">
          <div className="avatarwrap">
            <button className="avatar" onClick={() => setUserMenu((v) => !v)} title={user.name || t('Account')}>{face}</button>
            {/* The drawer's backdrop on a phone: a tap on it closes the drawer. */}
            {userMenu && mobile && <div className="drawer-scrim" onClick={() => setUserMenu(false)} />}
            {userMenu && (
              // Desktop: a dropdown. Phone: a left drawer (avatar + name up top, then rows with icons); the CSS does the reshaping.
              <div className="avatarmenu">
                <button className="who" onClick={() => go(to.profile())}>
                  <span className="who-avatar">{face}</span>
                  <span className="who-text"><b>{user.name || t('Signed in')}</b><small>{t('View profile')}</small></span>
                </button>
                <div className="sub">{window.location.host}</div>
                <button className="desktop-only" onClick={() => go(to.profile())}><MenuIco d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8a7 7 0 0 1 14 0" />{t('Profile')}</button>
                <button onClick={() => go(to.history())}><MenuIco d="M12 8v4l3 2M21 12a9 9 0 1 1-3-6.7M21 3v5h-5" /><span className="phone-only">{t('Listening history')}</span><span className="desktop-only">{t('History')}</span></button>
                <button onClick={() => go(to.downloads())}><MenuIco d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />{t('Downloads')}</button>
                <button onClick={() => go(to.settings())}><MenuIco d={GEAR} />{t('Settings')}</button>
                {user.role === 'admin' && <button onClick={() => go(to.dashboard())}><MenuIco d="M4 4h6v8H4zM14 4h6v4h-6zM14 12h6v8h-6zM4 16h6v4H4z" />{t('Dashboard')}</button>}
                <button onClick={() => go(to.quickConnect())}><MenuIco d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />{t('Quick Connect')}</button>
                <button onClick={() => void signOut()}><MenuIco d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />{t('Log out')}</button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div
        className={`shell ${openPanel ? 'with-panel' : ''} ${collapsed ? 'rail-collapsed' : ''} ${resizing ? 'resizing' : ''} ${mobileLib ? 'show-lib' : ''}`}
        style={{ '--rail-w': `${cols.rail}px`, '--panel-w': `${cols.panel}px` } as CSSProperties}
      >
        <Sidebar />
        <div className="rail-resizer" onPointerDown={onRailDown} onDoubleClick={onRailDouble} title={t('Drag to resize. Double-click to collapse.')} role="separator" aria-orientation="vertical" />
        {/* Keyed by address: a page starts afresh for each thing it shows. */}
        <Page key={loc.path} />
        {openPanel && <div className="panel-spacer rail-resizer" onPointerDown={onPanelDown} title={t('Drag to resize')} role="separator" aria-orientation="vertical" />}
        {openPanel && <RightPanel />}
      </div>

      {message && <div className={wrong ? 'toast wrong' : 'toast'} role={wrong ? 'alert' : 'status'}>{message}</div>}
      <Dialogs />

      {mobile && (
        <nav className="tabbar">
          {([['home', N_('Home'), TabHome, to.home()], ['search', N_('Search'), TabSearch, to.search()], ['library', N_('Your Library'), TabLib, '/library']] as const).map(([k, label, Icon, path]) => {
            const on = mobileTab === k && !mobileDetail;
            // Tapping the lit tab scrolls its page to the top.
            const tap = () => (on ? document.querySelector('.shell .content')?.scrollTo({ top: 0, behavior: 'smooth' }) : navigate(path));
            return (
              <button key={k} className={on ? 'on' : ''} onClick={tap}>
                <Icon on={on} /><span>{t(label)}</span>
              </button>
            );
          })}
        </nav>
      )}
      <PlayerBar />
      {full && <FullScreen />}
    </div>
  );
}

export { matchPath };
