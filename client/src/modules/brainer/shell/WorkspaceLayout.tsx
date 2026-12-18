import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronRight, Menu, Settings, X } from 'lucide-react';
import { Drawer } from '../../../shared/ui/Drawer.js';
import { Brand } from './Brand.js';
import { navigation } from './navigation.js';
import type { Page } from './navigation.js';
import './layout.css';

type Props = {
  currentPage: { id: Page; label: string; description: string };
  children: ReactNode;
};

type Preferences = {
  hour24: boolean;
  dotMatrix: boolean;
};

const prefKey = 'psetup.preferences';

function loadPreferences(): Preferences {
  try {
    const raw = window.localStorage.getItem(prefKey);
    if (!raw) return { hour24: true, dotMatrix: true };
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    return {
      hour24: parsed.hour24 !== false,
      dotMatrix: parsed.dotMatrix !== false
    };
  } catch {
    return { hour24: true, dotMatrix: true };
  }
}

function formatClock(hour24: boolean) {
  return new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: !hour24 }).format(new Date());
}

const configShortcuts = navigation
  .filter(section => section.label !== 'Workspace')
  .flatMap(section => [...section.items]);

export function WorkspaceLayout({ currentPage, children }: Props) {
  const [menu, setMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [prefs, setPrefs] = useState<Preferences>(loadPreferences);
  const [clock, setClock] = useState(() => formatClock(loadPreferences().hour24));

  useEffect(() => {
    const closeMenu = () => setMenu(false);
    window.addEventListener('hashchange', closeMenu);
    return () => window.removeEventListener('hashchange', closeMenu);
  }, []);

  useEffect(() => {
    setClock(formatClock(prefs.hour24));
    const timer = window.setInterval(() => setClock(formatClock(prefs.hour24)), 15_000);
    try { window.localStorage.setItem(prefKey, JSON.stringify(prefs)); } catch { /* ignore storage errors */ }
    return () => window.clearInterval(timer);
  }, [prefs]);

  const chat = currentPage.id === 'test-chat';
  return <div className={'workspace' + (chat ? ' workspace-chat' : '') + (prefs.dotMatrix ? '' : ' no-dot-matrix')}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
    {menu && <button className="nav-overlay" aria-label="Close navigation" onClick={() => setMenu(false)}/>}
    <aside className={'sidebar' + (menu ? ' expanded' : '')}>
      <div className="sidebar-brand">
        <div className="brand">
          <button type="button" className="brand-mark sidebar-settings" onClick={() => { setMenu(false); setSettingsOpen(true); }} aria-label="Settings" title="Settings">
            <Settings size={18} strokeWidth={2}/>
          </button>
          <a href="#overview" aria-label="PsetuP overview" onClick={() => setMenu(false)}><Brand/></a>
        </div>
        <button type="button" className="icon-button mobile-only" onClick={() => setMenu(false)} aria-label="Close navigation"><X size={20}/></button>
      </div>
      <nav aria-label="Management">
        {navigation.map(section => <div className="nav-group" key={section.label}>
          <h2>{section.label}</h2>
          {section.items.map(item => <a href={'#' + item.id} key={item.id} onClick={() => setMenu(false)} aria-current={currentPage.id === item.id ? 'page' : undefined}>
            <item.icon size={16} strokeWidth={2}/><span>{item.label}</span>
          </a>)}
        </div>)}
      </nav>
    </aside>
    <div className="workspace-main">
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-button mobile-only" onClick={() => setMenu(true)} aria-label="Open navigation" aria-expanded={menu}><Menu size={20}/></button>
          <span className="topbar-title"><span className="topbar-dot" aria-hidden="true"/>{chat ? 'TEST CHAT' : 'INFERENCE CONSOLE'}</span>
        </div>
        <div className="topbar-right" aria-hidden="true">
          <span className="topbar-clock">{clock}</span>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className={'page' + (chat ? ' page-chat' : '')}>
        <header className="page-header"><div><h1>{currentPage.label}</h1><p>{currentPage.description}</p></div></header>
        {children}
      </main>
    </div>
    {settingsOpen && <Drawer title="Settings" onClose={() => setSettingsOpen(false)}>
      <fieldset>
        <legend>Console display</legend>
        <label className="check">
          <input type="checkbox" checked={prefs.hour24} onChange={event => setPrefs(prev => ({ ...prev, hour24: event.currentTarget.checked }))}/>
          <span>Use 24-hour clock in topbar</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.dotMatrix} onChange={event => setPrefs(prev => ({ ...prev, dotMatrix: event.currentTarget.checked }))}/>
          <span>Show dot-matrix background texture</span>
        </label>
      </fieldset>
      <div className="settings-shortcuts">
        <h3>Configuration &amp; Governance</h3>
        <div className="settings-links">
          {configShortcuts.map(item => <a key={item.id} href={'#' + item.id} className="settings-link-card" onClick={() => setSettingsOpen(false)}>
            <span className="settings-link-icon"><item.icon size={17} strokeWidth={2}/></span>
            <span className="settings-link-copy">
              <strong>{item.label}</strong>
              <small>{item.description}</small>
            </span>
            <ChevronRight size={16} className="settings-link-arrow"/>
          </a>)}
        </div>
      </div>
    </Drawer>}
  </div>;
}
