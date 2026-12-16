const tokenInput = document.querySelector('#token');
const autoInput = document.querySelector('#auto');
const status = document.querySelector('#status');
const message = document.querySelector('#message');

chrome.storage.local.get(['token', 'autoCapture']).then(({ token = '', autoCapture = false }) => {
  tokenInput.value = token;
  autoInput.checked = autoCapture;
  status.textContent = token ? 'Saved' : 'Not connected';
  status.classList.toggle('connected', Boolean(token));
});

document.querySelector('#save').addEventListener('click', async () => {
  const token = tokenInput.value.trim();
  if (!token) { message.textContent = 'Paste the token from the desktop Settings page.'; return; }
  await chrome.storage.local.set({ token, autoCapture: autoInput.checked });
  const result = await chrome.runtime.sendMessage({ type: 'swiftload-test' });
  status.textContent = result?.ok ? 'Connected' : 'Offline';
  status.classList.toggle('connected', Boolean(result?.ok));
  message.textContent = result?.ok ? 'Ready. Right-click a link to send it, or enable auto-capture.' : (result?.error || 'Could not connect.');
});

autoInput.addEventListener('change', () => chrome.storage.local.set({ autoCapture: autoInput.checked }));
document.querySelector('#send').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !/^https?:/i.test(tab.url)) { message.textContent = 'This tab does not have a direct HTTP(S) URL.'; return; }
  const { token } = await chrome.storage.local.get('token');
  try {
    const response = await fetch('http://127.0.0.1:43129/enqueue', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token || ''}` }, body: JSON.stringify({ url: tab.url }) });
    message.textContent = response.ok ? 'Added to the SwiftLoad queue.' : 'Connection failed. Check the token and desktop app.';
  } catch { message.textContent = 'SwiftLoad desktop app is not running.'; }
});
