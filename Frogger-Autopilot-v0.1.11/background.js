'use strict';

const OFFSCREEN = chrome.runtime.getURL('offscreen.html');
const POPUP = chrome.runtime.getURL('popup.html');
const KEY_CODES = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
const FRAME_TIMEOUT = 1900;
const MOVE_COOLDOWN_MS = 115; // Minimum keyDown-to-keyDown interval; confirmation still required.
const KEY_HOLD_MS = 36; // Spans more than two 60 Hz frames, but releases sooner.
let session = null;
let lifecycle = Promise.resolve();
let status = { phase: 'idle', message: 'Open Happy Hopper and start a round.', capture: 'off' };

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
function queue(task) {
  const result = lifecycle.then(task);
  lifecycle = result.catch(() => {});
  return result;
}

function allowedUrl(url) {
  try {
    return ['https://happyhopper.org', 'https://www.happyhopper.org'].includes(new URL(url).origin);
  } catch (_) { return false; }
}

function snapshot() {
  return { ...status, busy: !!session && !session.cancelled };
}

async function hud(s, payload) {
  try {
    return await chrome.tabs.sendMessage(s.tabId, { type: 'FROGGER_HUD', payload }, { frameId: 0 });
  } catch (_) { return null; }
}

function setStatus(s, change) {
  if (session !== s) return;
  status = { ...status, ...change };
  void hud(s, { type: 'status', status: snapshot() });
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [OFFSCREEN]
  });
  if (!contexts.length) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['USER_MEDIA'],
      justification: 'Analyze video frames locally from the Happy Hopper tab.'
    });
  }
}

async function cleanUp(s, message, error = false) {
  if (session !== s) return;
  s.cancelled = true;
  clearInterval(s.watchdog);
  clearTimeout(s.focusTimer);
  if (s.attached) {
    if (s.pressedKey) {
      await chrome.debugger.sendCommand({ tabId: s.tabId }, 'Input.dispatchKeyEvent',
        keyEvent(s.pressedKey, 'keyUp')).catch(() => {});
    }
    await chrome.debugger.detach({ tabId: s.tabId }).catch(() => {});
  }
  await chrome.offscreen.closeDocument().catch(() => {});
  setStatus(s, { phase: error ? 'error' : 'idle', capture: error ? 'stopped' : 'off', message });
  session = null;
}

function requestStop(s, message, error = false) {
  if (!s || s.cancelled) return;
  s.cancelled = true;
  void queue(() => cleanUp(s, message, error));
}

// The extension action popup can briefly take focus away from its own tab.
// Startup needs only the selected allowed tab; actual input additionally
// requires the browser window to be focused. Never send input out of focus.
async function eligible(s, requireFocus = true) {
  if (!s || s.cancelled || session !== s) return false;
  const [tab, win] = await Promise.all([chrome.tabs.get(s.tabId), chrome.windows.get(s.windowId)]);
  return session === s && !s.cancelled && tab.id === s.tabId &&
    tab.windowId === s.windowId && tab.active && allowedUrl(tab.url) &&
    (!requireFocus || win.focused);
}

// WINDOW_ID_NONE is sometimes emitted while Chrome's own extension popup is
// opening or closing. Wait until the popup has closed before treating loss of
// focus as permanent. Switching tabs/navigating still stops immediately.
function scheduleFocusCheck(s, ms = 650) {
  clearTimeout(s.focusTimer);
  s.focusTimer = setTimeout(async () => {
    if (session !== s || s.cancelled) return;
    try {
      const [tab, win] = await Promise.all([chrome.tabs.get(s.tabId), chrome.windows.get(s.windowId)]);
      if (session !== s || s.cancelled) return;
      if (!tab.active || tab.windowId !== s.windowId || !allowedUrl(tab.url)) {
        requestStop(s, 'Stopped because the Happy Hopper tab was no longer selected.');
        return;
      }
      if (win.focused) return;
      if (!s.ready || Date.now() < s.focusGraceUntil) {
        scheduleFocusCheck(s, 650);
        return;
      }
      requestStop(s, 'Stopped because the game browser window lost focus.');
    } catch (err) {
      if (session === s && !s.cancelled) requestStop(s, 'Could not verify game-window focus: ' + (err?.message || String(err)), true);
    }
  }, ms);
}

async function start(tabId, boxes) {
  if (session) return { ok: false, error: 'Stop the current session before starting another.' };
  if (!Number.isInteger(tabId)) throw new Error('Open Happy Hopper in the active tab first.');
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || !allowedUrl(tab.url)) throw new Error('Open Happy Hopper in the active tab first.');
  const s = { id: crypto.randomUUID(), tabId, windowId: tab.windowId, attached: false, cancelled: false,
    ready: false, focusGraceUntil: 0, focusTimer: null, lastFrameAt: 0, lastSequence: 0, lastMoveAt: 0, lastClickAt: 0, lastHudAt: 0, hudCount: 0, clicksSent: 0, clicksRejected: 0 };
  session = s;
  status = { phase: 'starting', capture: 'starting', analyzed: 0, received: 0, hud: 0,
    message: 'Connecting to the Happy Hopper tab.' };
  const current = () => {
    if (s.cancelled || session !== s) throw new Error('Startup was interrupted. Keep Happy Hopper selected and try again.');
  };
  void hud(s, { type: 'reset', status: snapshot(), boxes });
  try {
    if (!await eligible(s, false)) throw new Error('Keep the Happy Hopper tab selected during startup.');
    await chrome.debugger.attach({ tabId }, '1.3');
    s.attached = true;
    current();
    await ensureOffscreen();
    current();
    // Chrome's documented service-worker-to-offscreen flow. Get the single-use
    // ID after the document exists so it is consumed immediately.
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    current();
    const reply = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'START_CAPTURE', id: s.id, streamId });
    current();
    if (!reply?.ok) throw new Error(reply?.error || 'The capture worker did not respond.');
    s.ready = true;
    // The popup closes after START_BOT replies; give Chrome time to restore
    // focus before interpreting a transient NONE event as a window switch.
    s.focusGraceUntil = Date.now() + 4500;
    s.lastFrameAt ||= Date.now();
    setStatus(s, s.lastSequence ? { capture: 'active' } : {
      phase: 'waiting', capture: 'active', message: 'Capture is active. Waiting for the first video frame.'
    });
    s.watchdog = setInterval(() => {
      if (s.cancelled || status.phase === 'stalled' || Date.now() - s.lastFrameAt < FRAME_TIMEOUT) return;
      setStatus(s, { phase: 'stalled', message: s.lastSequence
        ? 'No fresh vision updates. Input is paused while capture recovers.'
        : 'Capture opened, but no frame was analyzed and reported. No input has been sent.' });
    }, 450);
    return { ok: true };
  } catch (err) {
    const message = err?.message || String(err);
    await cleanUp(s, message, true);
    return { ok: false, error: message };
  }
}

const keyEvent = (key, type) => ({ type, key, code: key, windowsVirtualKeyCode: KEY_CODES[key] });

async function sendInput(s, message) {
  const click = message.type === 'GAME_CLICK_REQUEST';
  const clickState = reason => {
    if (click && s && session === s) status = { ...status, lastClickResult: reason };
  };
  if (!s?.ready || s.cancelled || s.inputBusy) {
    clickState('Restart click held: Chrome input is busy.');
    return { ok: false, retry: true, retryInMs: 35, reason: 'Input is not ready.' };
  }
  if (click && !['name-entry-ok', 'play-again', 'play-game'].includes(message.reason)) return { ok: false };
  if (!click && !Object.hasOwn(KEY_CODES, message.key)) return { ok: false };
  if (message.sequence !== s.lastSequence || Date.now() - s.lastFrameAt > 410) {
    clickState('Restart click held: frame became stale.');
    return { ok: false, retry: true, retryInMs: 45, reason: 'Waiting for a fresh frame.' };
  }
  // A stuck title screen should be rechecked and retried, not ignored for
  // several seconds. Offscreen requires two matching screen observations.
  const cooldown = click ? 1250 : MOVE_COOLDOWN_MS;
  const remaining = cooldown - (Date.now() - (click ? s.lastClickAt : s.lastMoveAt));
  if (remaining > 0) {
    clickState('Restart click waiting for retry cooldown.');
    return { ok: false, retry: true, retryInMs: Math.max(18, remaining), reason: 'Waiting between inputs.' };
  }
  s.inputBusy = true;
  const target = { tabId: s.tabId };
  try {
    if (!await eligible(s)) {
      if (click) {
        s.clicksRejected++;
        status = { ...status, clicksRejected: s.clicksRejected,
          lastClickResult: 'Mouse click not sent: game window not active.' };
      }
      return { ok: false, retry: true, retryInMs: 150, reason: 'Keep the Happy Hopper window selected.' };
    }
    let view = null;
    if (click) {
      // An embedded game may retain focus in its iframe while the main
      // document reports document.hasFocus() === false. Chrome already
      // confirmed the selected tab and focused window in eligible(). Do not
      // veto a valid game click using this unrelated page-level check.
      try {
        const layout = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
        const viewport = layout?.cssVisualViewport || layout?.cssLayoutViewport;
        if (viewport?.clientWidth && viewport?.clientHeight) {
          view = { width: viewport.clientWidth, height: viewport.clientHeight };
        }
      } catch (_) { /* Older CDP implementations use the DOM fallback. */ }
      if (!view) {
        const result = await chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
          expression: '({ width: innerWidth, height: innerHeight })', returnByValue: true
        });
        view = result?.result?.value;
      }
    }
    if (s.cancelled || session !== s || Date.now() - s.lastFrameAt > 410) {
      clickState('Restart click held: frame was stale before dispatch.');
      return { ok: false, retry: true, retryInMs: 55, reason: 'Waiting for fresh vision and an active game tab.' };
    }
    if (click) {
      const { x, y, frameWidth, frameHeight } = message;
      if (![x, y, frameWidth, frameHeight].every(Number.isFinite) ||
          !view?.width || !view?.height || x < 0 || y < 0 || x >= frameWidth || y >= frameHeight ||
          Math.abs((view.width / view.height) / (frameWidth / frameHeight) - 1) > 0.13) {
        s.clicksRejected++;
        status = { ...status, clicksRejected: s.clicksRejected,
          lastClickResult: 'Rejected: capture and page viewport dimensions disagree.' };
        return { ok: false, retry: true, retryInMs: 160,
          reason: 'Restart click rejected: screenshot and viewport sizes disagree.' };
      }
      // CDP takes viewport-relative CSS pixels (not pixels from a screenshot
      // captured at device scale). Send pointer movement + a full pressed/
      // released gesture. The HUD has pointer-events:none.
      const point = { x: x * view.width / frameWidth, y: y * view.height / frameHeight };
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent',
        { type: 'mouseMoved', ...point, button: 'none', buttons: 0 });
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent',
        { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
      await delay(65);
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent',
        { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
      s.lastClickAt = Date.now();
      s.clicksSent++;
      status = { ...status, clicksSent: s.clicksSent, clicksRejected: s.clicksRejected,
        lastClickResult: 'CDP mouse gesture sent (' + message.reason + '). Checking for screen transition.' };
    } else {
      s.pressedKey = message.key;
      // Measure cooldown from keyDown, not after keyUp, to avoid adding
      // the key-hold duration to every hop.
      s.lastMoveAt = Date.now();
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', keyEvent(message.key, 'keyDown'));
      await delay(KEY_HOLD_MS);
      if (!s.cancelled) await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', keyEvent(message.key, 'keyUp'));
      s.pressedKey = null;
    }
    return { ok: !s.cancelled };
  } catch (err) {
    const reason = 'Chrome input failed. ' + (err?.message || String(err));
    clickState('Restart click ERROR: ' + (err?.message || String(err)));
    if (!s.cancelled) requestStop(s, reason, true);
    return { ok: false, reason };
  } finally {
    s.inputBusy = false;
  }
}

function receiveVision(s, message) {
  const { sequence, vision, mode, framesAnalyzed, frameFps, visionCostMs } = message;
  if (!Number.isInteger(sequence) || sequence <= s.lastSequence || !vision) return { ok: false };
  s.lastFrameAt = Date.now();
  s.lastSequence = sequence;
  const { frameWidth, frameHeight, board, frog, lanes, homes, decision, screen, confidence, pausedReason, level, goalHome, levelChanged } = vision;
  status = { ...status, capture: 'active', phase: 'live', analyzed: Number.isFinite(framesAnalyzed) ? framesAnalyzed : sequence, received: sequence,
    frameFps: frameFps || 0, visionCostMs: visionCostMs || 0,
    mode, frameWidth, frameHeight, confidence,
    message: pausedReason || decision?.reason || 'Frame analyzed.' };
  const payload = { type: 'vision', sequence, board, frog, lanes, homes, decision, screen, confidence, pausedReason,
    level, goalHome, levelChanged, frameWidth, frameHeight, status: snapshot() };
  if (Date.now() - s.lastHudAt >= 180) {
    s.lastHudAt = Date.now();
    void hud(s, payload).then(reply => {
      if (session === s && !s.cancelled && reply?.rendered === sequence) status = { ...status, hud: ++s.hudCount };
    });
  }
  return { ok: true, ready: s.ready };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.url === POPUP) {
    if (message?.type === 'GET_STATUS') { respond(snapshot()); return false; }
    if (message?.type === 'START_BOT') {
      queue(() => start(message.tabId, !!message.boxes)).then(respond, err => respond({ ok: false, error: err.message }));
      return true;
    }
    if (message?.type === 'STOP_BOT') {
      requestStop(session, 'Stopped. Capture and debugger released.');
      lifecycle.then(() => respond(snapshot()));
      return true;
    }
  }
  const s = session;
  if (sender.url !== OFFSCREEN || !s || s.cancelled || message?.id !== s.id) return false;
  if (message.type === 'VISION_UPDATE') { respond(receiveVision(s, message)); return false; }
  if (message.type === 'CAPTURE_NOTE') {
    setStatus(s, { phase: status.phase === 'stalled' ? 'stalled' : 'waiting', capture: 'active',
      message: message.reason, analyzed: Math.max(status.analyzed || 0, message.analyzed || 0) });
    respond({ ok: true });
    return false;
  }
  if (message.type === 'CAPTURE_ENDED') {
    requestStop(s, 'The tab video stream ended. Start again to reconnect.', true);
    respond({ ok: true });
    return false;
  }
  if (message.type === 'MOVE_REQUEST' || message.type === 'GAME_CLICK_REQUEST') {
    sendInput(s, message).then(respond);
    return true;
  }
  return false;
});

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  const s = session;
  if (s?.tabId !== tabId || s.cancelled) return;
  s.attached = false;
  requestStop(s, 'Chrome detached the debugger (' + reason + '). Close game DevTools and start again.', true);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (session?.tabId === tabId && (change.status === 'loading' || (change.url && !allowedUrl(change.url)))) {
    requestStop(session, 'Stopped because the Happy Hopper tab navigated.');
  }
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (session?.tabId === tabId) requestStop(session, 'Stopped because the game tab closed.');
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (session?.windowId === windowId && session.tabId !== tabId) requestStop(session, 'Stopped because you switched tabs.');
});
chrome.windows.onFocusChanged.addListener(windowId => {
  const s = session;
  if (!s || s.cancelled) return;
  if (windowId === s.windowId) {
    clearTimeout(s.focusTimer);
    return;
  }
  // A popup can transiently produce WINDOW_ID_NONE. Confirm the window is
  // still unfocused after the popup/startup grace period before stopping.
  scheduleFocusCheck(s);
});
