import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

type Status = 'queued' | 'downloading' | 'paused' | 'complete' | 'cancelled' | 'error';
type Download = { id: string; url: string; filename: string; received: number; total: number | null; speed: number; status: Status; resumePending?: boolean; error?: string };
type Progress = { id: string; received: number; total: number | null; status: Status; filename: string; error?: string };
type Page = 'downloads' | 'queue' | 'settings' | 'about';

const fmt = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1073741824).toFixed(2)} GB`;
const getWindowApi = () => isTauri() ? getCurrentWindow() : null;

export default function App() {
  const [url, setUrl] = useState('');
  const [items, setItems] = useState<Download[]>([]);
  const [page, setPage] = useState<Page>('downloads');
  const [message, setMessage] = useState('Ready when you are.');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const launching = useRef<string | null>(null);
  const samples = useRef(new Map<string, { received: number; at: number }>());

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (isTauri()) listen<Progress>('download-progress', event => {
      const p = event.payload;
      const now = Date.now();
      const previous = samples.current.get(p.id);
      const speed = previous && now > previous.at ? Math.max(0, (p.received - previous.received) / ((now - previous.at) / 1000)) : 0;
      samples.current.set(p.id, { received: p.received, at: now });
      if (['paused', 'complete', 'cancelled', 'error'].includes(p.status)) launching.current = null;
      setItems(current => current.map(item => item.id === p.id ? { ...item, ...p, total: p.total ?? item.total, speed: p.status === 'downloading' ? speed : 0 } : item));
    }).then(fn => { unlisten = fn; });
    const windowApi = getWindowApi();
    if (windowApi) windowApi.isMaximized().then(setMaximized).catch(() => undefined);
    const unresize = windowApi ? windowApi.onResized(() => windowApi.isMaximized().then(setMaximized).catch(() => undefined)) : Promise.resolve(() => undefined);
    return () => { unlisten?.(); void unresize.then(fn => fn()); };
  }, []);

  // A single active transfer keeps the queue predictable; paused work keeps its partial file and can resume.
  useEffect(() => {
    if (launching.current || items.some(item => item.status === 'downloading')) return;
    const next = items.find(item => item.status === 'queued');
    if (!next) return;
    launching.current = next.id;
    samples.current.set(next.id, { received: next.received, at: Date.now() });
    const resumeExisting = Boolean(next.resumePending);
    setItems(current => current.map(item => item.id === next.id ? { ...item, status: 'downloading', resumePending: false } : item));
    const started = resumeExisting ? invoke('resume_download', { id: next.id }) : invoke<string>('start_download', { id: next.id, url: next.url });
    started.catch(error => {
      launching.current = null;
      setItems(current => current.map(item => item.id === next.id ? { ...item, status: 'error', error: String(error), speed: 0 } : item));
    });
  }, [items]);

  async function addDownload(event: React.FormEvent) {
    event.preventDefault();
    const candidate = url.trim();
    try {
      const parsed = new URL(candidate);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS links are supported.');
      const id = crypto.randomUUID();
      const filename = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || 'download');
      setItems(current => [...current, { id, url: parsed.href, filename: filename || 'download', received: 0, total: null, speed: 0, status: 'queued' }]);
      setUrl('');
      setMessage('Added to the download queue.');
    } catch (error) { setMessage(String(error)); }
  }

  async function checkForUpdates() {
    setCheckingUpdate(true);
    try {
      const update = await check();
      if (!update) { setMessage('You are up to date.'); return; }
      setMessage(`Installing version ${update.version}…`);
      await update.downloadAndInstall();
      setMessage('Update installed. Restarting…');
      await relaunch();
    } catch (error) { setMessage(`Update check failed: ${String(error)}`); }
    finally { setCheckingUpdate(false); }
  }

  async function pause(id: string) {
    try { await invoke('pause_download', { id }); setMessage('Download paused and kept in the queue.'); }
    catch (error) { setMessage(String(error)); }
  }
  function resume(id: string) {
    setItems(current => current.map(item => item.id === id ? { ...item, status: 'queued', resumePending: true } : item));
    setMessage('Added back to the queue.');
  }
  async function remove(id: string) {
    const item = items.find(entry => entry.id === id);
    if (!item) return;
    if (item.status === 'downloading' || item.status === 'paused') {
      try { await invoke('cancel_download', { id }); }
      catch (error) { setMessage(String(error)); return; }
    }
    if (launching.current === id) launching.current = null;
    setItems(current => current.map(entry => entry.id === id ? { ...entry, status: 'cancelled', speed: 0 } : entry));
    setMessage('Removed from the queue.');
  }
  async function windowAction(action: 'minimize' | 'toggleMaximize' | 'close') {
    const windowApi = getWindowApi();
    if (!windowApi) return;
    if (action === 'minimize') await windowApi.minimize();
    else if (action === 'toggleMaximize') await windowApi.toggleMaximize();
    else await windowApi.close();
  }

  const active = items.filter(item => item.status === 'downloading').length;
  const queued = items.filter(item => item.status === 'queued' || item.status === 'paused').length;
  const completed = items.filter(item => item.status === 'complete').length;
  const navItems: { key: Page; label: string; icon: string }[] = [
    { key: 'downloads', label: 'Downloads', icon: '↓' },
    { key: 'queue', label: 'Queue', icon: '≡' },
    { key: 'settings', label: 'Settings', icon: '⚙' },
    { key: 'about', label: 'About', icon: 'i' },
  ];

  return <main className="app-frame">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">S</span><span className="brand-name">SwiftLoad</span></div>
      <div className="nav-label">LIBRARY</div>
      <nav aria-label="Main navigation">
        {navItems.map(item => <button key={item.key} className={`nav-item ${page === item.key ? 'selected' : ''}`} onClick={() => setPage(item.key)}><span className="nav-icon">{item.icon}</span><span>{item.label}</span>{item.key === 'queue' && queued > 0 && <b className="nav-count">{queued}</b>}</button>)}
      </nav>
      <div className="sidebar-bottom"><span className="online-dot" />All systems ready<div className="sidebar-version">SwiftLoad <span>0.1.0</span></div></div>
    </aside>

    <section className="main-column">
      <header className="titlebar" data-tauri-drag-region>
        <span className="titlebar-title" data-tauri-drag-region>SwiftLoad <span>/</span> {navItems.find(item => item.key === page)?.label}</span>
        <div className="window-controls">
          <button aria-label="Minimize" title="Minimize" onClick={() => void windowAction('minimize')}>−</button>
          <button aria-label={maximized ? 'Restore' : 'Maximize'} title={maximized ? 'Restore' : 'Maximize'} onClick={() => void windowAction('toggleMaximize')}>{maximized ? '❐' : '□'}</button>
          <button className="close-control" aria-label="Close" title="Close" onClick={() => void windowAction('close')}>×</button>
        </div>
      </header>

      <div className="page-content">
        {page === 'downloads' && <>
          <div className="page-heading"><div><p className="eyebrow">YOUR FILES, IN ONE PLACE</p><h1>Downloads</h1><p className="subheading">A quiet home for everything you bring in.</p></div><button className="quiet-button" onClick={checkForUpdates} disabled={checkingUpdate}>{checkingUpdate ? 'Checking…' : 'Check for updates'}</button></div>
          <form className="add-form" onSubmit={addDownload}><label htmlFor="download-url">New download</label><div className="input-row"><span className="link-icon">↗</span><input id="download-url" value={url} onChange={e => setUrl(e.target.value)} placeholder="Paste a direct download link" type="url" required /><button type="submit">Add to queue <span>＋</span></button></div><div className="hint">Direct HTTP and HTTPS links · Files save to your Downloads folder</div></form>
          <div className="summary-row"><div><strong>{active}</strong><span>Active</span></div><div><strong>{queued}</strong><span>In queue</span></div><div><strong>{completed}</strong><span>Completed</span></div></div>
          <section className="downloads"><div className="section-head"><h2>Recent downloads</h2><span>{items.length} {items.length === 1 ? 'file' : 'files'}</span></div>
            {items.length === 0 ? <div className="empty"><div className="empty-icon">↓</div><strong>Your list is clear</strong><p>Add a link above to start a download.</p></div> : <div className="list">{items.map(item => {
              const percent = item.total ? Math.min(100, item.received / item.total * 100) : 0;
              const detail = item.status === 'error' ? item.error : item.status === 'complete' ? `Completed · ${fmt(item.received)}` : item.status === 'cancelled' ? 'Removed' : item.status === 'paused' ? `Paused · ${fmt(item.received)} downloaded` : item.status === 'queued' ? 'Waiting in queue' : `${fmt(item.received)}${item.total ? ` of ${fmt(item.total)}` : ' downloaded'}`;
              return <article className="download" key={item.id}><div className="file-icon">⇩</div><div className="file-info"><div className="file-title-row"><strong title={item.filename}>{item.filename}</strong><span className={`badge ${item.status}`}>{item.status}</span></div><span className="file-detail">{detail}</span><div className="progress"><i className={item.status} style={{ width: `${item.status === 'complete' ? 100 : percent}%` }} /></div></div><div className="download-meta">{item.status === 'downloading' ? <><b>{fmt(item.speed)}/s</b><span>{item.total ? `${Math.floor(percent)}%` : '—'}</span></> : item.status === 'complete' ? <b>{fmt(item.received)}</b> : null}</div><div className="item-actions">{item.status === 'downloading' && <button className="icon-button" onClick={() => void pause(item.id)} title="Pause and queue" aria-label="Pause and queue">Ⅱ</button>}{item.status === 'paused' && <button className="icon-button" onClick={() => void resume(item.id)} title="Resume" aria-label="Resume">▶</button>}{item.status === 'queued' && <button className="icon-button" onClick={() => setItems(current => current.map(entry => entry.id === item.id ? { ...entry, status: 'queued' } : entry))} title="Waiting in queue" aria-label="Waiting in queue">⋯</button>}{!['complete', 'cancelled'].includes(item.status) && <button className="icon-button remove-button" onClick={() => void remove(item.id)} title="Remove" aria-label="Remove">×</button>}</div></article>;
            })}</div>}
          </section>
        </>}

        {page === 'queue' && <>
          <div className="page-heading"><div><p className="eyebrow">UP NEXT</p><h1>Queue</h1><p className="subheading">Pause a transfer to keep it here and resume later.</p></div></div>
          <div className="queue-summary"><span className="queue-symbol">≡</span><div><strong>{queued} waiting</strong><p>{active ? 'One download is currently in progress.' : 'The next item starts automatically.'}</p></div></div>
          <section className="downloads queue-page"><div className="section-head"><h2>Waiting and paused</h2></div>{items.filter(item => item.status === 'queued' || item.status === 'paused' || item.status === 'downloading').length === 0 ? <div className="empty"><div className="empty-icon">✓</div><strong>Queue is empty</strong><p>New downloads will appear here.</p></div> : <div className="list">{items.filter(item => item.status === 'queued' || item.status === 'paused' || item.status === 'downloading').map(item => <article className="queue-item" key={item.id}><div className="queue-number">{item.status === 'downloading' ? '↓' : '·'}</div><div><strong>{item.filename}</strong><span>{item.status === 'downloading' ? `Downloading · ${fmt(item.speed)}/s` : item.status === 'paused' ? `Paused · ${fmt(item.received)} saved` : 'Waiting'}</span></div>{item.status === 'paused' && <button className="small-action" onClick={() => void resume(item.id)}>Resume</button>}{item.status === 'downloading' && <button className="small-action" onClick={() => void pause(item.id)}>Pause</button>}</article>)}</div>}</section>
        </>}

        {page === 'settings' && <>
          <div className="page-heading"><div><p className="eyebrow">MAKE IT YOURS</p><h1>Settings</h1><p className="subheading">A few simple preferences for SwiftLoad.</p></div></div>
          <section className="settings-card"><div><strong>Appearance</strong><p>A calm, bright morning palette.</p></div><span className="setting-value"><i /> Morning</span></section>
          <section className="settings-card"><div><strong>Download location</strong><p>Files are saved to your system Downloads folder.</p></div><span className="setting-value">Downloads</span></section>
          <section className="settings-card"><div><strong>Automatic updates</strong><p>Updates are verified before they are installed.</p></div><button className="quiet-button" onClick={checkForUpdates} disabled={checkingUpdate}>{checkingUpdate ? 'Checking…' : 'Check now'}</button></section>
          <p className="settings-message" role="status">{message}</p>
        </>}

        {page === 'about' && <>
          <div className="page-heading"><div><p className="eyebrow">A LITTLE ABOUT THIS APP</p><h1>About SwiftLoad</h1><p className="subheading">A simple, focused home for your downloads.</p></div></div>
          <section className="about-card"><div className="about-mark">S</div><h2>SwiftLoad</h2><p className="about-version">Version 0.1.0 · Download manager</p><div className="about-rule"/><div className="about-row"><span>Repository</span><a href="https://github.com/Manixpcshot/SwiftLoad" target="_blank" rel="noreferrer">github.com/Manixpcshot/SwiftLoad ↗</a></div><div className="about-row"><span>Created by</span><strong>Manixpcshot</strong></div><div className="about-row"><span>Built with</span><strong>Tauri · React</strong></div></section>
        </>}
      </div>
      <footer className="statusbar"><span><i className="online-dot" />{message}</span><span>SwiftLoad <b>·</b> v0.1.0</span></footer>
    </section>
  </main>;
}
