import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
import packageInfo from '../package.json';

type Status = 'queued' | 'downloading' | 'paused' | 'complete' | 'cancelled' | 'error';
type Download = { id: string; url: string; filename: string; received: number; total: number | null; speed: number; status: Status; path?: string; addedAt?: number; resumePending?: boolean; error?: string };
type Progress = { id: string; received: number; total: number | null; status: Status; filename: string; error?: string };
type ExtensionDownload = { id: string; url: string; filename: string; path: string };
type Page = 'downloads' | 'queue' | 'settings' | 'about';
type Theme = 'light' | 'dark' | 'midnight' | 'plum' | 'ember' | 'ocean' | 'violet' | 'sunset';
type FontChoice = 'system' | 'rounded' | 'serif' | 'mono';
const APP_VERSION = packageInfo.version;
const fontOptions: { id: FontChoice; label: string }[] = [{ id: 'system', label: 'System' }, { id: 'rounded', label: 'Rounded' }, { id: 'serif', label: 'Serif' }, { id: 'mono', label: 'Mono' }];
const themeOptions: { id: Theme; label: string }[] = [{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'midnight', label: 'Midnight' }, { id: 'plum', label: 'Plum' }, { id: 'ember', label: 'Ember' }, { id: 'ocean', label: 'Ocean' }, { id: 'violet', label: 'Violet' }, { id: 'sunset', label: 'Sunset' }];

const fmt = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1073741824).toFixed(2)} GB`;
const getWindowApi = () => isTauri() ? getCurrentWindow() : null;
const fa: Record<string, string> = {Downloads:'دانلودها',Queue:'صف دانلود',Settings:'تنظیمات',About:'درباره',LIBRARY:'کتابخانه', 'All systems ready':'همه‌چیز آماده است','YOUR FILES, IN ONE PLACE':'همهٔ فایل‌ها، یک‌جا','A quiet home for everything you bring in.':'جایی ساده و مرتب برای دانلودهای شما.','Check for updates':'بررسی به‌روزرسانی','Checking…':'در حال بررسی…','New download':'دانلود جدید','Paste a direct download link':'لینک مستقیم دانلود را اینجا وارد کنید','Add to queue':'افزودن به صف','Direct HTTP and HTTPS links · Files save to your Downloads folder':'لینک مستقیم HTTP یا HTTPS · فایل‌ها در پوشهٔ دانلود ذخیره می‌شوند',Active:'در حال دانلود','In queue':'در صف',Completed:'تکمیل‌شده','Recent downloads':'دانلودهای اخیر',file:'فایل',files:'فایل','Your list is clear':'هنوز چیزی اینجا نیست','Add a link above to start a download.':'برای شروع، لینک دانلود را وارد کنید.','UP NEXT':'در انتظار دانلود','Pause a transfer to keep it here and resume later.':'دانلود را مکث کنید تا بعداً از همین‌جا ادامه دهید.',waiting:'در انتظار','One download is currently in progress.':'یک دانلود در حال انجام است.','The next item starts automatically.':'دانلود بعدی خودکار آغاز می‌شود.','Waiting and paused':'در انتظار و متوقف‌شده','Queue is empty':'صف خالی است','New downloads will appear here.':'دانلودهای تازه اینجا نمایش داده می‌شوند.','MAKE IT YOURS':'شخصی‌سازی','A few simple preferences for SwiftLoad.':'تنظیمات سادهٔ SwiftLoad را تغییر دهید.',Appearance:'ظاهر','A calm, bright morning palette.':'پوستهٔ روشن و آرام صبحگاهی.',Font:'فونت',System:'سیستمی',Rounded:'گرد',Serif:'سریف',Mono:'تک‌فاصله‌ای','Pause all':'مکث همه','Resume all':'ادامهٔ همه','Clear completed':'پاک‌کردن تکمیل‌شده‌ها',Light:'روشن',Dark:'تیره',Midnight:'نیمه‌شب',Plum:'آلویی',Ember:'اخگری',Ocean:'اقیانوس',Violet:'بنفش',Sunset:'غروب','Chrome extension':'افزونهٔ Chrome','Copy setup token':'کپی توکن اتصال','Copied!':'کپی شد!','Connecting Chrome extension':'اتصال افزونهٔ Chrome','Extension setup':'راه‌اندازی افزونه','local extension server':'سرور محلی افزونه','Load the extension':'افزونه را بارگذاری کنید','in Chrome':'در Chrome','and paste the token from SwiftLoad Settings.':'و توکن بخش تنظیمات SwiftLoad را وارد کنید.','Chrome requires your confirmation before installing extensions.':'Chrome برای نصب افزونه تأیید شما را لازم دارد.','Auto-capture works with public direct HTTP(S) links only; browser sign-in cookies are not shared.':'دریافت خودکار فقط برای لینک‌های مستقیم و عمومی HTTP(S) کار می‌کند؛ کوکی ورود مرورگر منتقل نمی‌شود.','Desktop app only':'فقط برنامهٔ دسکتاپ','Ready':'آماده','Download location':'محل ذخیرهٔ دانلود','Files are saved to your system Downloads folder.':'فایل‌ها در پوشهٔ دانلود سیستم ذخیره می‌شوند.','Automatic updates':'به‌روزرسانی خودکار','Updates are verified before they are installed.':'پیش از نصب، به‌روزرسانی بررسی می‌شود.','Check now':'بررسی',Language:'زبان','A LITTLE ABOUT THIS APP':'دربارهٔ این برنامه','About SwiftLoad':'دربارهٔ SwiftLoad','A simple, focused home for your downloads.':'مدیریتی ساده برای دانلودهای شما.',Repository:'مخزن پروژه','Created by':'سازنده','Built with':'ساخته‌شده با',queued:'در صف',downloading:'در حال دانلود',paused:'متوقف',complete:'تکمیل‌شده',cancelled:'لغوشده',error:'خطا',Removed:'حذف‌شده',Waiting:'در انتظار','Waiting in queue':'در انتظار در صف',Downloading:'در حال دانلود',Paused:'متوقف',Resume:'ادامه',Remove:'حذف','Pause and queue':'مکث و افزودن به صف',downloaded:'دانلودشده',saved:'ذخیره‌شده',of:'از','You are up to date.':'برنامه به‌روز است.','Update installed. Restarting…':'به‌روزرسانی نصب شد؛ در حال راه‌اندازی مجدد…','Added to the download queue.':'به صف دانلود افزوده شد.','Download paused and kept in the queue.':'دانلود متوقف و در صف نگه داشته شد.','Added back to the queue.':'به صف بازگردانده شد.','Removed from the queue.':'از صف حذف شد.'};

export default function App() {
  const [url, setUrl] = useState('');
  const [items, setItems] = useState<Download[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('swiftload-download-history') || '[]') as Download[];
      return Array.isArray(saved) ? saved.map(item => ({ ...item, status: item.status === 'downloading' ? 'paused' as const : item.status, speed: 0 })) : [];
    } catch { return []; }
  });
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [page, setPage] = useState<Page>('downloads');
  const [navTop, setNavTop] = useState(() => localStorage.getItem('swiftload-nav-top') === 'true');
  const [message, setMessage] = useState('Ready when you are.');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => { const saved = localStorage.getItem('swiftload-theme'); return themeOptions.some(option => option.id === saved) ? saved as Theme : 'light'; });
  const [fontChoice, setFontChoice] = useState<FontChoice>(() => { const saved = localStorage.getItem('swiftload-font'); return fontOptions.some(option => option.id === saved) ? saved as FontChoice : 'system'; });
  const [lang, setLang] = useState<'en' | 'fa'>(() => localStorage.getItem('swiftload-language') === 'fa' ? 'fa' : 'en');
  const [selectedDownload, setSelectedDownload] = useState<string | null>(null);
  const [accent, setAccent] = useState(() => localStorage.getItem('swiftload-accent') || '#5478ed');
  const [compactRows, setCompactRows] = useState(() => localStorage.getItem('swiftload-compact') === 'true');
  const [showCompleted, setShowCompleted] = useState(() => localStorage.getItem('swiftload-show-completed') !== 'false');
  const [maxConcurrent, setMaxConcurrent] = useState(() => Math.max(1, Math.min(8, Number(localStorage.getItem('swiftload-max-concurrent')) || 3)));
  const [speedLimit, setSpeedLimit] = useState(() => Math.max(0, Math.min(10 * 1024 * 1024, Number(localStorage.getItem('swiftload-speed-limit')) || 0)));
  const [downloadFolder, setDownloadFolder] = useState('');
  const [extensionToken, setExtensionToken] = useState('');
  const [extensionCopied, setExtensionCopied] = useState(false);
  const tr = (text: string) => lang === 'fa' ? (fa[text] || text) : text;
  const samples = useRef(new Map<string, { received: number; at: number; speed: number; smoothedAt: number }>());
  const startingDownloads = useRef(new Set<string>());

  useEffect(() => {
    if (!isTauri()) return;
    invoke<string>('extension_token').then(setExtensionToken).catch(() => undefined);
    invoke<string>('get_download_folder').then(setDownloadFolder).catch(() => undefined);
    invoke<Array<{ id: string; url: string; filename: string; received: number; path: string }>>('restore_downloads').then(restored => {
      if (!restored.length) return;
      setItems(current => {
        const byId = new Map(current.map(item => [item.id, item]));
        for (const item of restored) {
          const existing = byId.get(item.id);
          byId.set(item.id, { ...existing, ...item, total: existing?.total ?? null, speed: 0, status: 'paused', addedAt: existing?.addedAt ?? Date.now() });
        }
        return [...byId.values()];
      });
    }).catch(error => setMessage(`Could not restore downloads: ${String(error)}`));
  }, []);

  async function copyExtensionToken() {
    if (!extensionToken) return;
    try { await navigator.clipboard.writeText(extensionToken); setExtensionCopied(true); window.setTimeout(() => setExtensionCopied(false), 1800); }
    catch { setMessage('Clipboard access is unavailable.'); }
  }

  useEffect(() => {
    localStorage.setItem('swiftload-theme', theme);
    localStorage.setItem('swiftload-language', lang);
    localStorage.setItem('swiftload-font', fontChoice);
    localStorage.setItem('swiftload-accent', accent);
    localStorage.setItem('swiftload-compact', String(compactRows));
    localStorage.setItem('swiftload-show-completed', String(showCompleted));
    localStorage.setItem('swiftload-nav-top', String(navTop));
    localStorage.setItem('swiftload-max-concurrent', String(maxConcurrent));
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
  }, [theme, lang, fontChoice, accent, compactRows, showCompleted, maxConcurrent, navTop]);

  useEffect(() => {
    localStorage.setItem('swiftload-speed-limit', String(speedLimit));
    if (isTauri()) invoke('set_speed_limit', { limitBytesPerSec: speedLimit }).catch(error => setMessage(`Could not apply speed limit: ${String(error)}`));
  }, [speedLimit]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { localStorage.setItem('swiftload-download-history', JSON.stringify(items.slice(-500).map(item => ({ ...item, speed: 0 })))); }
      catch { /* Keep active transfers working even if local storage is full. */ }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [items]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let unlistenExtension: (() => void) | undefined;
    if (isTauri()) listen<ExtensionDownload>('extension-download', event => {
      const download = event.payload;
      setItems(current => current.some(item => item.id === download.id) ? current : [...current, { ...download, received: 0, total: null, speed: 0, status: 'downloading', addedAt: Date.now() }]);
      setMessage(lang === 'fa' ? 'دانلود جدید از Chrome دریافت شد.' : 'New download received from Chrome.');
    }).then(fn => { if (disposed) fn(); else unlistenExtension = fn; }).catch(error => { if (!disposed) setMessage(`Could not listen for Chrome downloads: ${String(error)}`); });
    if (isTauri()) listen<Progress>('download-progress', event => {
      const p = event.payload;
      const now = Date.now();
      const previous = samples.current.get(p.id);
      let speed = previous?.speed ?? 0;
      let smoothedAt = previous?.smoothedAt ?? now;
      let sampleReceived = previous?.received ?? p.received;
      let sampleAt = previous?.at ?? now;
      if (previous && now - previous.at >= 650) {
        const elapsed = (now - previous.at) / 1000;
        const instant = Math.max(0, (p.received - previous.received) / elapsed);
        const alpha = 1 - Math.exp(-(now - previous.at) / 2200);
        speed = speed === 0 ? instant : speed + alpha * (instant - speed);
        smoothedAt = now;
        sampleReceived = p.received;
        sampleAt = now;
      }
      samples.current.set(p.id, { received: sampleReceived, at: sampleAt, speed, smoothedAt });
      setItems(current => current.map(item => item.id === p.id ? { ...item, ...p, total: p.total ?? item.total, speed: p.status === 'downloading' ? speed : 0 } : item));
    }).then(fn => { if (disposed) fn(); else unlisten = fn; }).catch(error => { if (!disposed) setMessage(`Could not listen for download progress: ${String(error)}`); });
    const windowApi = getWindowApi();
    if (windowApi) windowApi.isMaximized().then(value => { if (!disposed) setMaximized(value); }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); unlistenExtension?.(); };
  }, []);

  // Keep the configured number of transfers active while preserving queue order.
  useEffect(() => {
    const activeCount = items.filter(item => item.status === 'downloading').length;
    const slots = Math.max(0, maxConcurrent - activeCount - startingDownloads.current.size);
    const starting = items.filter(item => item.status === 'queued' && !startingDownloads.current.has(item.id)).slice(0, slots);
    if (!starting.length) return;
    const ids = new Set(starting.map(item => item.id));
    starting.forEach(item => startingDownloads.current.add(item.id));
    setItems(current => current.map(item => ids.has(item.id) ? { ...item, status: 'downloading', resumePending: false } : item));
    starting.forEach(item => {
      samples.current.set(item.id, { received: item.received, at: Date.now(), speed: 0, smoothedAt: Date.now() });
      const task = item.resumePending ? invoke<string>('resume_download', { id: item.id }).then(() => item.path || '') : invoke<string>('start_download', { id: item.id, url: item.url });
      task.then(async path => {
        const current = itemsRef.current.find(entry => entry.id === item.id);
        if (current?.status === 'cancelled') { await invoke('cancel_download', { id: item.id }).catch(() => undefined); return; }
        if (path) setItems(currentItems => currentItems.map(entry => entry.id === item.id ? { ...entry, path } : entry));
      }).catch(error => setItems(currentItems => currentItems.map(entry => entry.id === item.id && entry.status !== 'cancelled' ? { ...entry, status: 'error', error: String(error), speed: 0 } : entry)))
        .finally(() => startingDownloads.current.delete(item.id));
    });
  }, [items, maxConcurrent]);

  async function addDownload(event: React.FormEvent) {
    event.preventDefault();
    const candidate = url.trim();
    try {
      const parsed = new URL(candidate);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS links are supported.');
      const id = crypto.randomUUID();
      const filename = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || 'download');
      setItems(current => [...current, { id, url: parsed.href, filename: filename || 'download', received: 0, total: null, speed: 0, status: 'queued', addedAt: Date.now() }]);
      setUrl('');
      setMessage(tr('Added to the download queue.'));
    } catch (error) { setMessage(String(error)); }
  }

  async function chooseDownloadFolder() {
    if (!isTauri()) { setMessage('Folder selection is available in the desktop app.'); return; }
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: lang === 'fa' ? 'انتخاب پوشهٔ دانلود' : 'Choose download folder' });
      if (!selected || Array.isArray(selected)) return;
      const saved = await invoke<string>('set_download_folder', { path: selected });
      setDownloadFolder(saved);
      setMessage(lang === 'fa' ? 'پوشهٔ دانلود ذخیره شد.' : 'Download folder saved.');
    } catch (error) { setMessage(String(error)); }
  }

  async function openDownloadedFile(item: Download) {
    if (!item.path || !isTauri()) return;
    try { await openPath(item.path); } catch (error) { setMessage(String(error)); }
  }

  async function openItemFolder(item: Download) {
    if (!isTauri()) return;
    try {
      if (item.path) await revealItemInDir(item.path);
      else await openPath(downloadFolder);
    } catch (error) { setMessage(String(error)); }
  }

  async function openDownloadFolder() {
    if (!downloadFolder || !isTauri()) return;
    try { await openPath(downloadFolder); } catch (error) { setMessage(String(error)); }
  }

  async function checkForUpdates() {
    setCheckingUpdate(true);
    try {
      const update = await check();
      if (!update) { setMessage(tr('You are up to date.')); return; }
      setMessage(`Installing version ${update.version}…`);
      await update.downloadAndInstall();
      setMessage(tr('Update installed. Restarting…'));
      await relaunch();
    } catch (error) { setMessage(`Update check failed: ${String(error)}`); }
    finally { setCheckingUpdate(false); }
  }

  async function pause(id: string) {
    setItems(current => current.map(item => item.id === id ? { ...item, status: 'paused', speed: 0 } : item));
    try { await invoke('pause_download', { id }); setMessage(tr('Download paused and kept in the queue.')); }
    catch (error) {
      setItems(current => current.map(item => item.id === id && item.status === 'paused' ? { ...item, status: 'downloading' } : item));
      setMessage(String(error));
    }
  }
  function retry(id: string) {
    samples.current.delete(id);
    setItems(current => current.map(item => item.id === id ? { ...item, status: 'queued', received: 0, total: null, speed: 0, error: undefined, resumePending: false } : item));
    setMessage(lang === 'fa' ? 'دانلود دوباره به صف اضافه شد.' : 'Download queued for retry.');
  }
  function resume(id: string) {
    setItems(current => current.map(item => item.id === id ? { ...item, status: 'queued', resumePending: true } : item));
    setMessage(tr('Added back to the queue.'));
  }
  async function pauseAll() {
    const current = items.filter(item => item.status === 'downloading');
    try {
      await Promise.all(current.map(item => invoke('pause_download', { id: item.id })));
      setMessage(lang === 'fa' ? 'همهٔ دانلودهای فعال متوقف شدند.' : 'All active downloads paused.');
    } catch (error) { setMessage(String(error)); }
  }
  function resumeAll() {
    setItems(current => current.map(item => item.status === 'paused' ? { ...item, status: 'queued', resumePending: true } : item));
    setMessage(lang === 'fa' ? 'دانلودهای متوقف‌شده به صف برگشتند.' : 'Paused downloads returned to the queue.');
  }
  function clearCompleted() {
    setItems(current => current.filter(item => item.status !== 'complete'));
    setMessage(lang === 'fa' ? 'دانلودهای تکمیل‌شده پاک شدند.' : 'Completed downloads cleared.');
  }
  async function remove(id: string) {
    const item = itemsRef.current.find(entry => entry.id === id);
    if (!item) return;
    setItems(current => current.map(entry => entry.id === id ? { ...entry, status: 'cancelled', speed: 0 } : entry));
    samples.current.delete(id);
    if (item.status === 'downloading' || item.status === 'paused' || item.resumePending) {
      try { await invoke('cancel_download', { id }); }
      catch (error) {
        // A just-started transfer may not have registered its native task yet; its start handler
        // observes the cancelled UI state and cancels as soon as registration completes.
        const current = itemsRef.current.find(entry => entry.id === id);
        if (current?.status !== 'cancelled') { setMessage(String(error)); return; }
      }
    }
    setMessage(tr('Removed from the queue.'));
  }
  async function windowAction(action: 'minimize' | 'toggleMaximize' | 'close') {
    const windowApi = getWindowApi();
    if (!windowApi) return;
    if (action === 'minimize') await windowApi.minimize();
    else if (action === 'toggleMaximize') { await windowApi.toggleMaximize(); setMaximized(await windowApi.isMaximized()); }
    else await windowApi.close();
  }

  const active = items.filter(item => item.status === 'downloading').length;
  const queued = items.filter(item => item.status === 'queued' || item.status === 'paused').length;
  const completed = items.filter(item => item.status === 'complete').length;
  const selectedItem = items.find(item => item.id === selectedDownload);
  const navItems: { key: Page; label: string; icon: string }[] = [
    { key: 'downloads', label: tr('Downloads'), icon: '↓' },
    { key: 'queue', label: tr('Queue'), icon: '≡' },
    { key: 'settings', label: tr('Settings'), icon: '⚙' },
    { key: 'about', label: tr('About'), icon: 'i' },
  ];

  return <main style={{ '--custom-accent': accent } as React.CSSProperties} className={`app-frame theme-${theme} font-${fontChoice} ${navTop ? 'nav-top' : ''} ${["dark", "midnight", "plum", "ember"].includes(theme) ? "dark-mode" : ""} ${lang === "fa" ? "rtl" : ""}`} dir={lang === "fa" ? "rtl" : "ltr"}>
    <header className="titlebar" data-tauri-drag-region onMouseDown={event => { if (event.button === 0 && !(event.target as HTMLElement).closest('button')) void getWindowApi()?.startDragging(); }} onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button')) void windowAction('toggleMaximize'); }}>
        <span className="titlebar-title" data-tauri-drag-region>SwiftLoad <span>/</span> {navItems.find(item => item.key === page)?.label}</span>
        <div className="window-controls">
          <button aria-label="Minimize" title="Minimize" onClick={() => void windowAction('minimize')}>−</button>
          <button aria-label={maximized ? 'Restore' : 'Maximize'} title={maximized ? 'Restore' : 'Maximize'} onClick={() => void windowAction('toggleMaximize')}>{maximized ? '❐' : '□'}</button>
          <button className="close-control" aria-label="Close" title="Close" onClick={() => void windowAction('close')}>×</button>
        </div>
      </header>
    <aside className="sidebar">
      <div className="brand"><img className="brand-logo" src="/swiftload-icon-transparent.png" alt="" /><span className="brand-name">SwiftLoad</span></div>
      <div className="nav-label">{tr("LIBRARY")}</div>
      <nav aria-label="Main navigation">
        {navItems.map(item => <button key={item.key} className={`nav-item ${page === item.key ? 'selected' : ''}`} onClick={() => setPage(item.key)}><span className="nav-icon">{item.icon}</span><span>{item.label}</span>{item.key === 'queue' && queued > 0 && <b className="nav-count">{queued}</b>}</button>)}
      </nav>
      <div className="sidebar-bottom"><span className="online-dot" />{tr("All systems ready")}<div className="sidebar-version">SwiftLoad <span>{APP_VERSION}</span></div></div>
    </aside>

    <section className="main-column">
      <div className="page-content">
        {page === 'downloads' && <>
          <div className="page-heading"><div><p className="eyebrow">{tr("YOUR FILES, IN ONE PLACE")}</p><h1>{tr("Downloads")}</h1><p className="subheading">{tr("A quiet home for everything you bring in.")}</p></div><button className="quiet-button" onClick={checkForUpdates} disabled={checkingUpdate}>{checkingUpdate ? tr('Checking…') : tr('Check for updates')}</button></div>
          <div className="idm-toolbar" role="toolbar" aria-label={lang === 'fa' ? 'ابزارهای دانلود' : 'Download tools'}>
            <button className="idm-tool primary" onClick={() => document.getElementById('download-url')?.focus()}><span>＋</span>{lang === 'fa' ? 'دانلود جدید' : 'Add URL'}</button>
            <button className="idm-tool" disabled={!selectedItem || !['paused','queued'].includes(selectedItem.status)} onClick={() => selectedItem && resume(selectedItem.id)}><span>▶</span>{lang === 'fa' ? 'ادامه' : 'Resume'}</button>
            <button className="idm-tool" disabled={!selectedItem || selectedItem.status !== 'downloading'} onClick={() => selectedItem && void pause(selectedItem.id)}><span>Ⅱ</span>{lang === 'fa' ? 'توقف' : 'Stop'}</button>
            <button className="idm-tool danger" disabled={!selectedItem || ['cancelled','complete'].includes(selectedItem.status)} onClick={() => selectedItem && void remove(selectedItem.id)}><span>×</span>{lang === 'fa' ? 'حذف' : 'Delete'}</button>
            <i className="idm-divider" />
            <button className="idm-tool" onClick={() => setPage('settings')}><span>⚙</span>{lang === 'fa' ? 'تنظیمات' : 'Options'}</button>
          </div>
          <form className="add-form" onSubmit={addDownload}><label htmlFor="download-url">{tr("New download")}</label><div className="input-row"><span className="link-icon">↗</span><input id="download-url" value={url} onChange={e => setUrl(e.target.value)} placeholder={tr("Paste a direct download link")} type="url" required /><button type="submit">{tr("Add to queue")} <span>＋</span></button></div><div className="hint">{tr("Direct HTTP and HTTPS links · Files save to your Downloads folder")}</div></form>
          <div className="summary-row"><div><strong>{active}</strong><span>{tr("Active")}</span></div><div><strong>{queued}</strong><span>{tr("In queue")}</span></div><div><strong>{completed}</strong><span>{tr("Completed")}</span></div></div>
          <section className="downloads"><div className="section-head"><h2>{tr("Recent downloads")}</h2><div className="section-actions">{active > 0 && <button className="toolbar-button" onClick={() => void pauseAll()}>{tr('Pause all')}</button>}{items.some(item => item.status === 'paused') && <button className="toolbar-button" onClick={resumeAll}>{tr('Resume all')}</button>}{completed > 0 && <button className="toolbar-button" onClick={clearCompleted}>{tr('Clear completed')}</button>}<span>{items.length} {items.length === 1 ? tr('file') : tr('files')}</span></div></div>
            {items.length === 0 ? <div className="empty"><img className="empty-illustration" src="/illustration-downloads.svg" alt="" /><div className="empty-icon">↓</div><strong>{tr("Your list is clear")}</strong><p>{tr("Add a link above to start a download.")}</p></div> : <div className="list">{items.filter(item => showCompleted || item.status !== 'complete').map(item => {
              const percent = item.total ? Math.min(100, item.received / item.total * 100) : 0;
              const detail = item.status === 'error' ? item.error : item.status === 'complete' ? `Completed · ${fmt(item.received)}` : item.status === 'cancelled' ? 'Removed' : item.status === 'paused' ? `Paused · ${fmt(item.received)} downloaded` : item.status === 'queued' ? 'Waiting in queue' : `${fmt(item.received)}${item.total ? ` of ${fmt(item.total)}` : ' downloaded'}`;
              return <article className={`download ${compactRows ? 'compact-row' : ''} ${selectedDownload === item.id ? 'selected-download' : ''}`} key={item.id} onClick={() => setSelectedDownload(selectedDownload === item.id ? null : item.id)}><div className={`file-icon file-icon-${(item.filename.split('.').pop() || 'file').toLowerCase()}`}>{(item.filename.split('.').pop() || '↓').slice(0, 3).toUpperCase()}</div><div className="file-info"><div className="file-title-row"><strong title={item.filename}>{item.filename}</strong><span className={`badge ${item.status}`}>{tr(item.status)}</span></div><span className="file-detail">{detail}</span><div className="progress"><i className={item.status} style={{ width: `${item.status === 'complete' ? 100 : percent}%` }} /></div></div><div className="download-meta">{item.status === 'downloading' ? <><b>{fmt(item.speed)}/s</b><span>{item.total ? `${Math.floor(percent)}%` : '—'}</span></> : item.status === 'complete' ? <b>{fmt(item.received)}</b> : null}</div><div className="item-actions">{item.status === 'downloading' && <button className="icon-button" onClick={e => { e.stopPropagation(); void pause(item.id); }} title={tr("Pause and queue")} aria-label={tr("Pause and queue")}><svg className="action-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1.5"/><rect x="14" y="4" width="4" height="16" rx="1.5"/></svg></button>}{item.status === 'paused' && <button className="icon-button" onClick={e => { e.stopPropagation(); void resume(item.id); }} title={tr("Resume")} aria-label={tr("Resume")}>▶</button>}{item.status === 'queued' && <button className="icon-button" onClick={e => { e.stopPropagation(); setItems(current => current.map(entry => entry.id === item.id ? { ...entry, status: 'queued' } : entry)); }} title="Waiting in queue" aria-label="Waiting in queue">⋯</button>}{item.status === 'error' && <button className="icon-button retry-button" onClick={e => { e.stopPropagation(); retry(item.id); }} title={lang === 'fa' ? 'تلاش دوباره' : 'Retry download'} aria-label={lang === 'fa' ? 'تلاش دوباره' : 'Retry download'}>↻</button>}{!['complete', 'cancelled'].includes(item.status) && <button className="icon-button remove-button" onClick={e => { e.stopPropagation(); void remove(item.id); }} title={tr("Remove")} aria-label={tr("Remove")}><svg className="action-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>}</div></article>;
            })}</div>}
            {items.filter(item => item.id === selectedDownload).map(item => <aside className="download-details" key={`detail-${item.id}`}><div className="detail-heading"><div className="file-icon detail-file-icon">{(item.filename.split('.').pop() || '↓').slice(0, 3).toUpperCase()}</div><div><strong>{item.filename}</strong><span>{tr(item.status)} · {fmt(item.received)}{item.total ? ` / ${fmt(item.total)}` : ''}</span></div><button className="icon-button" onClick={() => setSelectedDownload(null)} aria-label="Close details">×</button></div><div className="detail-progress"><div><span>{item.total ? `${Math.floor(item.received / item.total * 100)}%` : tr(item.status)}</span><b>{item.status === 'downloading' ? `${fmt(item.speed)}/s` : fmt(item.received)}</b></div><div className="progress"><i className={item.status} style={{ width: `${item.status === 'complete' ? 100 : item.total ? Math.min(100, item.received / item.total * 100) : 0}%` }} /></div></div><div className="detail-row"><span>{lang === 'fa' ? 'محل ذخیره' : 'Saved to'}</span><b>{item.path || downloadFolder || tr('Downloads')}</b></div><div className="detail-row"><span>{lang === 'fa' ? 'حجم' : 'Size'}</span><b>{fmt(item.received)}{item.total ? ` / ${fmt(item.total)}` : ''}</b></div><div className="detail-row"><span>{lang === 'fa' ? 'افزوده‌شده' : 'Added at'}</span><b>{item.addedAt ? new Date(item.addedAt).toLocaleString(lang === 'fa' ? 'fa-IR' : undefined) : '—'}</b></div><div className="detail-row"><span>{lang === 'fa' ? 'پیوند فایل' : 'Source URL'}</span><a href={item.url} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>{item.url}</a></div><div className="detail-actions">{item.status === 'error' && <button className="quiet-button retry-detail" onClick={() => retry(item.id)}>↻ {lang === 'fa' ? 'تلاش دوباره' : 'Retry download'}</button>}<button className="quiet-button" disabled={!item.path || item.status !== 'complete'} onClick={() => void openDownloadedFile(item)}>↗ {lang === 'fa' ? 'بازکردن فایل' : 'Open file'}</button><button className="quiet-button" onClick={() => void openItemFolder(item)}>▣ {lang === 'fa' ? 'نمایش فایل در پوشه' : 'Show in folder'}</button></div></aside>)}
          </section>
        </>}

        {page === 'queue' && <>
          <div className="page-heading"><div><p className="eyebrow">{tr("UP NEXT")}</p><h1>{tr("Queue")}</h1><p className="subheading">{tr("Pause a transfer to keep it here and resume later.")}</p></div></div>
          <div className="queue-summary"><img className="queue-illustration" src="/illustration-queue.svg" alt=""/><div><strong>{queued} {tr("waiting")}</strong><p>{active ? tr('One download is currently in progress.') : tr('The next item starts automatically.')}</p></div></div>
          <section className="downloads queue-page"><div className="section-head"><h2>{tr("Waiting and paused")}</h2></div>{items.filter(item => item.status === 'queued' || item.status === 'paused' || item.status === 'downloading').length === 0 ? <div className="empty"><img className="empty-illustration" src="/illustration-queue.svg" alt="" /><div className="empty-icon">✓</div><strong>{tr("Queue is empty")}</strong><p>{tr("New downloads will appear here.")}</p></div> : <div className="list">{items.filter(item => item.status === 'queued' || item.status === 'paused' || item.status === 'downloading').map(item => <article className="queue-item" key={item.id}><div className="queue-number">{item.status === 'downloading' ? '↓' : '·'}</div><div><strong>{item.filename}</strong><span>{item.status === 'downloading' ? `${tr('Downloading')} · ${fmt(item.speed)}/s` : item.status === 'paused' ? `${tr('Paused')} · ${fmt(item.received)} ${tr('saved')}` : tr('Waiting')}</span></div>{item.status === 'paused' && <button className="small-action" onClick={() => void resume(item.id)}>Resume</button>}{item.status === 'downloading' && <button className="small-action" onClick={() => void pause(item.id)}>Pause</button>}</article>)}</div>}</section>
        </>}

        {page === 'settings' && <>
          <div className="page-heading"><div><p className="eyebrow">{tr("MAKE IT YOURS")}</p><h1>{tr("Settings")}</h1><p className="subheading">{tr("A few simple preferences for SwiftLoad.")}</p></div><img className="page-illustration" src="/illustration-settings.svg" alt=""/></div>
          <section className="settings-card"><div><strong>{tr("Appearance")}</strong><p>{tr("A calm, bright morning palette.")}</p></div><div className="choice-pills theme-choices">{themeOptions.map(option => <button key={option.id} className={theme === option.id ? "active" : ""} onClick={() => setTheme(option.id)}>{tr(option.label)}</button>)}</div></section>
          <section className="settings-card"><div><strong>{tr("Download location")}</strong><p>{downloadFolder || tr("Files are saved to your system Downloads folder.")}</p></div><div className="location-actions"><button className="quiet-button" onClick={() => void chooseDownloadFolder()}>{lang === 'fa' ? 'انتخاب پوشه' : 'Choose folder'}</button><button className="quiet-button" onClick={() => void openDownloadFolder()} disabled={!downloadFolder}>{lang === 'fa' ? 'بازکردن پوشه' : 'Open folder'}</button></div></section>
          <section className="settings-card"><div><strong>{lang === 'fa' ? 'محدودیت سرعت دانلود' : 'Download speed limit'}</strong><p>{lang === 'fa' ? 'سقف سرعت کلی برای همهٔ دانلودهای فعال' : 'A shared cap across all active downloads'}</p></div><select className="speed-limit-select" value={speedLimit} onChange={e => setSpeedLimit(Number(e.target.value))} aria-label={lang === 'fa' ? 'محدودیت سرعت دانلود' : 'Download speed limit'}><option value={0}>{lang === 'fa' ? 'بدون محدودیت' : 'Unlimited'}</option><option value={131072}>128 KB/s</option><option value={262144}>256 KB/s</option><option value={524288}>512 KB/s</option><option value={1048576}>1 MB/s</option><option value={2097152}>2 MB/s</option><option value={5242880}>5 MB/s</option><option value={10485760}>10 MB/s</option></select></section>
          <section className="settings-card"><div><strong>{lang === 'fa' ? 'دانلودهای هم‌زمان' : 'Concurrent downloads'}</strong><p>{lang === 'fa' ? 'تعداد فایل‌هایی که هم‌زمان دانلود می‌شوند' : 'How many files SwiftLoad transfers at once'}</p></div><label className="concurrency-setting"><input type="range" min="1" max="8" value={maxConcurrent} onChange={e => setMaxConcurrent(Number(e.target.value))}/><b>{maxConcurrent}</b></label></section>
          <section className="settings-card"><div><strong>{tr("Automatic updates")}</strong><p>{tr("Updates are verified before they are installed.")}</p></div><button className="quiet-button" onClick={checkForUpdates} disabled={checkingUpdate}>{checkingUpdate ? tr('Checking…') : tr('Check now')}</button></section>
          <section className="settings-card"><div><strong>{tr('Font')}</strong><p>{lang === 'fa' ? 'انتخاب قلم نمایش برنامه' : 'Choose the app typeface'}</p></div><div className="choice-pills font-choices">{fontOptions.map(option => <button key={option.id} className={fontChoice === option.id ? 'active' : ''} onClick={() => setFontChoice(option.id)}>{tr(option.label)}</button>)}</div></section>
          <section className="settings-card"><div><strong>{lang === 'fa' ? 'رنگ دلخواه' : 'Custom accent color'}</strong><p>{lang === 'fa' ? 'رنگ اصلی دکمه‌ها و نشانگرها' : 'Personalize buttons and highlights'}</p></div><label className="color-setting"><input type="color" value={accent} onChange={e => setAccent(e.target.value)} aria-label="Custom accent color"/><code>{accent.toUpperCase()}</code></label></section>
          <section className="settings-card preference-card"><div><strong>{lang === 'fa' ? 'نمایش و کتابخانه' : 'Downloads display'}</strong><p>{lang === 'fa' ? 'چیدمان و نمایش فایل‌های تکمیل‌شده' : 'Tune the download list to your workflow'}</p></div><div className="setting-toggles"><label><input type="checkbox" checked={compactRows} onChange={e => setCompactRows(e.target.checked)}/>{lang === 'fa' ? 'ردیف‌های فشرده' : 'Compact rows'}</label><label><input type="checkbox" checked={showCompleted} onChange={e => setShowCompleted(e.target.checked)}/>{lang === 'fa' ? 'نمایش دانلودهای کامل‌شده' : 'Show completed files'}</label></div></section>
          <section className="settings-card preference-card"><div><strong>{lang === 'fa' ? 'جایگاه منوی بخش‌ها' : 'Navigation layout'}</strong><p>{lang === 'fa' ? 'انتخاب کنید منوی دانلودها و تنظیمات کجا نمایش داده شود' : 'Choose where the section navigation appears'}</p></div><label className="setting-switch"><span>{lang === 'fa' ? 'منوی افقی بالا' : 'Horizontal top menu'}</span><input type="checkbox" checked={navTop} onChange={e => setNavTop(e.target.checked)}/></label></section>
          <section className="settings-card"><div><strong>{tr("Language")}</strong><p>English · فارسی</p></div><div className="choice-pills"><button className={lang === "en" ? "active" : ""} onClick={() => setLang("en")}>English</button><button className={lang === "fa" ? "active" : ""} onClick={() => setLang("fa")}>فارسی</button></div></section>
          <section className="extension-card"><div className="extension-heading"><span className="extension-icon">⌁</span><div><strong>{tr("Chrome extension")}</strong><p>{tr("local extension server")} · localhost only</p></div><span className="bridge-state"><i />{isTauri() ? tr('Ready') : tr('Desktop app only')}</span></div><div className="extension-download"><a className="quiet-button" href="https://github.com/Manixpcshot/SwiftLoad/releases/latest" target="_blank" rel="noreferrer">↓ {lang === 'fa' ? 'دانلود افزونه از صفحهٔ ریلیز GitHub' : 'Get extension from GitHub Releases'} ↗</a><span>{lang === 'fa' ? 'بستهٔ سورس مخزن؛ پوشهٔ chrome-extension را در Chrome بارگذاری کنید.' : 'GitHub source archive includes the chrome-extension folder.'}</span></div><div className="extension-setup"><b>{tr("Extension setup")}</b><p>{tr("Load the extension")} <code>chrome-extension</code> {tr("in Chrome")} (<code>chrome://extensions</code> → Developer mode → Load unpacked), {tr("and paste the token from SwiftLoad Settings.")}</p><div className="token-row"><code>{extensionToken || 'Launch the desktop app to generate a secure token'}</code><button className="quiet-button" onClick={copyExtensionToken} disabled={!extensionToken}>{extensionCopied ? tr("Copied!") : tr("Copy setup token")}</button></div><small>{tr("Chrome requires your confirmation before installing extensions.")} {tr("Auto-capture works with public direct HTTP(S) links only; browser sign-in cookies are not shared.")}</small></div></section>
          <p className="settings-message" role="status">{message}</p>
        </>}

        {page === 'about' && <>
          <div className="page-heading"><div><p className="eyebrow">{tr("A LITTLE ABOUT THIS APP")}</p><h1>{tr("About SwiftLoad")}</h1><p className="subheading">{tr("A simple, focused home for your downloads.")}</p></div></div>
          <section className="about-card"><img className="about-mark app-icon" src="/swiftload-icon.png" alt="" /><h2>SwiftLoad</h2><p className="about-version">Version {APP_VERSION} · Download manager</p><div className="about-rule"/><div className="about-row"><span>{tr("Repository")}</span><a href="https://github.com/Manixpcshot/SwiftLoad" target="_blank" rel="noreferrer">github.com/Manixpcshot/SwiftLoad ↗</a></div><div className="about-row"><span>{tr("Created by")}</span><strong>Manixpcshot</strong></div><div className="about-row"><span>{tr("Built with")}</span><strong>Tauri · React</strong></div></section>
        </>}
      </div>
      <footer className="statusbar"><span><i className="online-dot" />{message}</span><span>SwiftLoad <b>·</b> v{APP_VERSION}</span></footer>
    </section>
  </main>;
}
