import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

type Download = { id: string; url: string; filename: string; received: number; total: number | null; status: 'queued' | 'downloading' | 'complete' | 'cancelled' | 'error'; error?: string };
type Progress = { id: string; received: number; total: number | null; status: Download['status']; filename: string; error?: string };
const fmt = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1073741824).toFixed(2)} GB`;

export default function App() {
  const [url, setUrl] = useState('');
  const [items, setItems] = useState<Download[]>([]);
  const [message, setMessage] = useState('Files are saved to your Downloads folder.');
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<Progress>('download-progress', event => {
      const p = event.payload;
      setItems(current => current.map(item => item.id === p.id ? { ...item, ...p } : item));
    }).then(fn => { unlisten = fn; });
    return () => unlisten?.();
  }, []);

  async function addDownload(event: React.FormEvent) {
    event.preventDefault();
    const candidate = url.trim();
    let pendingId = '';
    try {
      const parsed = new URL(candidate);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS links are supported.');
      const id = crypto.randomUUID();
      pendingId = id;
      const filename = parsed.pathname.split('/').filter(Boolean).pop() || 'download';
      setItems(current => [{ id, url: parsed.href, filename, received: 0, total: null, status: 'queued' }, ...current]);
      await invoke<string>('start_download', { id, url: parsed.href });
      setUrl(''); setMessage('Download started.');
    } catch (error) {
      if (pendingId) setItems(current => current.map(item => item.id === pendingId ? { ...item, status: 'error', error: String(error) } : item));
      setMessage(String(error));
    }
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
  async function cancel(id: string) {
    try { await invoke('cancel_download', { id }); }
    catch (error) { setMessage(String(error)); }
  }
  const active = items.filter(item => item.status === 'queued' || item.status === 'downloading').length;

  return <main className="shell">
    <header><a className="brand" href="#"><span className="brand-mark">S</span><span>swift<span className="accent">load</span><small>DOWNLOAD MANAGER</small></span></a><div className="header-actions"><button className="update-button" onClick={checkForUpdates} disabled={checkingUpdate}>{checkingUpdate ? 'CHECKING…' : 'CHECK FOR UPDATES'}</button><div className="status"><i /> READY</div></div></header>
    <section className="intro"><div className="eyebrow">SIMPLE. FAST. YOURS.</div><h1>Downloads, <em>in motion.</em></h1><p>Add a direct link and SwiftLoad will take it from here.</p></section>
    <form className="add-form" onSubmit={addDownload}><label htmlFor="download-url">Download link</label><div className="input-row"><span className="link-icon">↗</span><input id="download-url" value={url} onChange={e => setUrl(e.target.value)} placeholder="Paste a URL to get started" type="url" required /><button type="submit"><span>↓</span> Start download</button></div><div className="hint">HTTP and HTTPS links are supported</div></form>
    <section className="downloads"><div className="section-head"><h2>Your downloads</h2><span>{active} ACTIVE <b>·</b> {items.length} TOTAL</span></div>
      {items.length === 0 ? <div className="empty"><div className="empty-icon">↓</div><strong>No downloads yet</strong><p>Your downloads will show up here.</p></div> : <div className="list">{items.map(item => { const percent = item.total ? Math.min(100, item.received / item.total * 100) : 0; return <article className="download" key={item.id}><div className="file-icon">⇩</div><div className="file-info"><strong title={item.filename}>{item.filename}</strong><span>{item.status === 'error' ? item.error : item.status === 'complete' ? `Saved · ${fmt(item.received)}` : item.status === 'cancelled' ? 'Cancelled' : `${fmt(item.received)}${item.total ? ` of ${fmt(item.total)}` : ' · size unknown'}`}</span><div className="progress"><i className={item.status} style={{ width: `${item.status === 'complete' ? 100 : percent}%` }} /></div></div><div className="item-right">{item.status === 'downloading' || item.status === 'queued' ? <><b>{item.total ? `${Math.floor(percent)}%` : '…'}</b><button className="cancel" onClick={() => cancel(item.id)} aria-label={`Cancel ${item.filename}`} title="Cancel download">×</button></> : <span className={`badge ${item.status}`}>{item.status}</span>}</div></article>; })}</div>}
    </section><footer><span>SWIFTLOAD <b>·</b> v0.1.0</span><span>{message}</span></footer>
  </main>;
}
