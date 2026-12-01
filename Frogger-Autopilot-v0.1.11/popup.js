'use strict';

const byId = id => document.getElementById(id);
const startBtn = byId('startBtn');
const stopBtn = byId('stopBtn');
const siteState = byId('siteState');
const labels = { idle: 'Not running', starting: 'Starting capture', waiting: 'Waiting for video',
  live: 'Analyzing frames', stalled: 'Waiting for fresh frames', error: 'Needs attention' };
let tab;
let pending = false;
let localError = '';

function allowed(url) {
  try {
    return ['https://happyhopper.org', 'https://www.happyhopper.org'].includes(new URL(url).origin);
  } catch (_) { return false; }
}

async function refresh() {
  if (pending) return;
  try {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    if (pending) return;
    const phase = status?.phase || 'idle';
    const onSite = allowed(tab?.url);
    startBtn.disabled = !onSite || !!status?.busy;
    stopBtn.disabled = !status?.busy;
    byId('boxes').disabled = !!status?.busy;
    siteState.className = 'notice ' + (onSite ? 'good' : 'bad');
    siteState.textContent = onSite ? 'Happy Hopper tab detected.' : 'Open https://happyhopper.org/ in the active tab.';
    byId('statusTitle').textContent = localError ? labels.error : labels[phase];
    byId('statusText').textContent = localError || status?.message || 'Open Happy Hopper to begin.';
    byId('statusDot').className = 'dot' + (phase === 'live' ? ' on' : phase === 'error' || localError ? ' err' : '');
    byId('captureState').textContent = { off: 'Off', starting: 'Starting', active: 'Active', stopped: 'Stopped' }[status?.capture] || 'Off';
    byId('analyzed').textContent = status?.analyzed || 0;
    byId('received').textContent = status?.received || 0;
    byId('rendered').textContent = status?.hud || 0;
    const size = status?.frameWidth ? ' · ' + status.frameWidth + '×' + status.frameHeight : '';
    const speed = status?.frameFps ? ' · ' + status.frameFps + ' FPS' : '';
    byId('frameMode').textContent = status?.mode ? status.mode + speed + size : '—';
  } catch (err) {
    byId('statusTitle').textContent = 'Needs attention';
    byId('statusText').textContent = err?.message || String(err);
  }
}

startBtn.addEventListener('click', async () => {
  if (!tab?.id || pending) return;
  pending = true;
  localError = '';
  startBtn.disabled = true;
  byId('statusTitle').textContent = 'Starting capture';
  byId('statusText').textContent = 'Connecting to the Happy Hopper tab.';
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'START_BOT', tabId: tab.id, boxes: byId('boxes').checked });
    if (!reply?.ok) throw new Error(reply?.error || 'The extension did not respond.');
    window.close();
  } catch (err) {
    localError = err?.message || String(err);
  } finally {
    pending = false;
    void refresh();
  }
});

stopBtn.addEventListener('click', async () => {
  if (pending) return;
  pending = true;
  localError = '';
  stopBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: 'STOP_BOT' });
  } catch (err) {
    localError = err?.message || String(err);
  } finally {
    pending = false;
    void refresh();
  }
});

void refresh();
setInterval(refresh, 350);
