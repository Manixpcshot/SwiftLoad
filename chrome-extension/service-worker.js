const BRIDGE = 'http://127.0.0.1:43129';

async function sendToSwiftLoad(url) {
  const { token, autoCapture } = await chrome.storage.local.get(['token', 'autoCapture']);
  if (!token) throw new Error('Add the connection token in the extension popup first.');
  const response = await fetch(`${BRIDGE}/enqueue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify({ url })
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'SwiftLoad is not reachable.');
  return { autoCapture };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'swiftload-download-link', title: 'Download link with SwiftLoad', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'swiftload-download-page', title: 'Send this page to SwiftLoad', contexts: ['page'] });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = info.linkUrl || tab?.url;
  if (!url || !/^https?:/i.test(url)) return;
  try {
    await sendToSwiftLoad(url);
    chrome.action.setBadgeBackgroundColor({ color: '#43c779' });
    chrome.action.setBadgeText({ text: 'OK' });
  } catch (error) {
    console.warn('SwiftLoad context-menu forwarding failed:', error);
    chrome.action.setBadgeBackgroundColor({ color: '#d46b62' });
    chrome.action.setBadgeText({ text: '!' });
  }
});

// Optional capture: enqueue first, then cancel the browser transfer only after desktop acknowledgement.
chrome.downloads.onCreated.addListener(async item => {
  const { token, autoCapture } = await chrome.storage.local.get(['token', 'autoCapture']);
  if (!autoCapture || !token || !/^https?:/i.test(item.url || '')) return;
  try {
    const response = await fetch(`${BRIDGE}/enqueue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ url: item.url })
    });
    if (!response.ok) throw new Error('SwiftLoad rejected this download.');
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
    await chrome.downloads.removeFile(item.id).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: '#43c779' });
    chrome.action.setBadgeText({ text: 'OK' });
  } catch (error) {
    // Leave browser download untouched if forwarding fails.
    console.warn('SwiftLoad could not capture this download:', error);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type !== 'swiftload-test') return;
  (async () => {
    const { token } = await chrome.storage.local.get('token');
    const response = await fetch(`${BRIDGE}/health`, { headers: { Authorization: `Bearer ${token || ''}` } });
    if (!response.ok) throw new Error('Token rejected or SwiftLoad is not running.');
    return true;
  })().then(() => reply({ ok: true })).catch(error => reply({ ok: false, error: String(error.message || error) }));
  return true;
});
