import { Component, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { loadLanguage, t } from './lib/i18n.ts';
import './styles/app.css';
import './styles/mobile-nowplaying.css';
import './styles/mobile-home-search.css';
import './styles/mobile-library.css';

// A throw inside React would unmount everything: a black page with no word
// of why. The page says what stopped and offers a reload.
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ padding: '24px', color: '#fff', background: '#000', minHeight: '100vh', fontFamily: 'system-ui, sans-serif' }}>
        <h2 style={{ margin: '0 0 8px' }}>{t('Slopify stopped')}</h2>
        <p style={{ opacity: 0.8, margin: '0 0 16px' }}>{String(this.state.error.message || this.state.error)}</p>
        <button type="button" onClick={() => window.location.reload()} style={{ padding: '10px 18px', borderRadius: 999, border: 0, background: '#1db954', color: '#000', fontWeight: 700 }}>{t('Reload')}</button>
      </div>
    );
  }
}

// The words come first, so nothing renders in the wrong language.
void loadLanguage().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Boundary>
        <App />
      </Boundary>
    </StrictMode>,
  );
});
