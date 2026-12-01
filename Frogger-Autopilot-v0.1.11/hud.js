(() => {
  'use strict';
  if (window.__froggerAutopilotHudInstalled) return;
  window.__froggerAutopilotHudInstalled = true;

  const host = document.createElement('div');
  host.id = 'frogger-autopilot-hud-host';
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  (document.documentElement || document.body).appendChild(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    #layer { position:fixed; inset:0; pointer-events:none; }
    canvas { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
    #panel { position:fixed; top:12px; right:12px; width:260px; padding:10px 12px; border:1px solid #4a5b70; border-radius:10px; background:rgba(7,12,20,.91); color:#eef5ff; box-shadow:0 7px 26px #0008; font:12px/1.4 system-ui,sans-serif; pointer-events:none; }
    #head { display:flex; justify-content:space-between; gap:8px; align-items:center; font-size:13px; font-weight:750; }
    #pill { padding:2px 7px; border-radius:99px; background:#243243; color:#cad4e1; font-size:10px; }
    #pill.on { background:#123d20; color:#a9f7b9; }
    #detail { margin-top:6px; color:#c0cada; min-height:32px; overflow-wrap:anywhere; }
    #meta { border-top:1px solid #354155; margin-top:7px; padding-top:6px; display:flex; justify-content:space-between; gap:8px; color:#8fa0b5; font-size:10px; }
    #warn { color:#ffd18a; margin-top:5px; }
    #pipeline { margin-top:6px; color:#c0cada; font-variant-numeric:tabular-nums; font-size:10px; }
  `;
  const layer = document.createElement('div');
  layer.id = 'layer';
  const canvas = document.createElement('canvas');
  const panel = document.createElement('div');
  panel.id = 'panel';
  panel.innerHTML = '<div id="head"><span>🐸 Frogger v0.1.11</span><span id="pill">IDLE</span></div><div id="detail">Open the extension popup to start.</div><div id="warn"></div><div id="pipeline"></div><div id="meta"><span id="frog">Frog: —</span><span id="homes">Homes: —</span><span id="confidence">Vision: —</span></div>';
  layer.append(canvas, panel);
  shadow.append(style, layer);
  const c = canvas.getContext('2d');
  const pill = panel.querySelector('#pill');
  const detail = panel.querySelector('#detail');
  const warn = panel.querySelector('#warn');
  const pipeline = panel.querySelector('#pipeline');
  const frogText = panel.querySelector('#frog');
  const homesText = panel.querySelector('#homes');
  const confidenceText = panel.querySelector('#confidence');
  let latest = null;
  let showBoxes = false;
  let status = { phase: 'idle', message: 'Open the extension popup to start.' };

  function fit() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function draw() {
    c.clearRect(0, 0, window.innerWidth, window.innerHeight);
    if (!showBoxes || !latest?.board || !latest.frameWidth || !latest.frameHeight) return;
    const sx = window.innerWidth / latest.frameWidth;
    const sy = window.innerHeight / latest.frameHeight;
    const b = latest.board;
    const x = b.left * sx, y = b.top * sy, w = b.width * sx;
    c.lineWidth = 2;
    c.strokeStyle = '#69ff88';
    c.strokeRect(x, y, w, Math.max(2, (b.startY + b.rowStep * .42 - b.top) * sy));

    for (const lane of latest.lanes || []) {
      const cy = b.yCenters[lane.row] * sy;
      for (const object of lane.objects || []) {
        const color = lane.type === 'road' ? '#ffad54' : (object.kind === 'log' ? '#ffc078' : (object.kind === 'turtle' ? '#4ae8ed' : '#ff6565'));
        c.strokeStyle = color;
        c.lineWidth = 2;
        c.strokeRect(object.left * sx, cy - b.rowStep * .27 * sy, object.width * sx, b.rowStep * .54 * sy);
      }
    }
    if (latest.frog) {
      c.beginPath();
      c.arc(latest.frog.x * sx, latest.frog.y * sy, Math.max(10, b.cell * .36 * sx), 0, Math.PI * 2);
      c.strokeStyle = '#ffffff';
      c.lineWidth = 2.5;
      c.stroke();
      c.fillStyle = '#39e75a';
      c.font = 'bold 11px system-ui';
      c.fillText('FROG', latest.frog.x * sx + 13, latest.frog.y * sy - 10);
    }
    if (latest.decision?.destination) {
      const target = latest.decision.destination;
      c.strokeStyle = '#39e8ff';
      c.lineWidth = 2;
      c.strokeRect((target.x - b.cell * 0.44) * sx, (target.y - b.rowStep * 0.40) * sy, b.cell * 0.88 * sx, b.rowStep * 0.80 * sy);
    }
    if (latest.screen && Number.isFinite(latest.screen.x) && Number.isFinite(latest.screen.y)) {
      c.beginPath();
      c.arc(latest.screen.x * sx, latest.screen.y * sy, Math.max(13, b.cell * 0.30 * sx), 0, Math.PI * 2);
      c.strokeStyle = '#ffe45c';
      c.lineWidth = 3;
      c.stroke();
    }
    if (latest.screen?.box) {
      const box = latest.screen.box;
      c.strokeStyle = '#ff4f70';
      c.strokeRect(box.left * sx, box.top * sy, (box.right - box.left) * sx, (box.bottom - box.top) * sy);
    }
  }

  function render() {
    const labels = { starting: 'STARTING', waiting: 'WAITING', live: 'LIVE', stalled: 'STALLED', error: 'ERROR' };
    pill.textContent = labels[status.phase] || 'IDLE';
    pill.className = status.phase === 'live' ? 'on' : '';
    detail.textContent = status.message || 'Waiting for game image…';
    warn.textContent = status.phase === 'live' && !latest?.frog && latest?.board && !latest?.screen
      ? 'No frog lock. Movement is paused.' : '';
    pipeline.textContent = status.capture && status.capture !== 'off'
      ? 'Capture ' + status.capture + ' · analyzed ' + (status.analyzed || 0)
        + ' · HUD received ' + (latest?.sequence || 0)
        + (status.frameFps ? ' · ' + status.frameFps + ' fps' : '')
        + (status.mode ? ' · ' + status.mode : '')
        + (status.clicksSent || status.clicksRejected ?
          ' · restart gestures ' + (status.clicksSent||0) + ' sent / ' + (status.clicksRejected||0) + ' blocked' : '') : '';
    if (latest?.screen && status.lastClickResult) warn.textContent = status.lastClickResult;
    if (latest?.frog) frogText.textContent = `Frog: row ${latest.frog.row + 1}, col ${latest.frog.col + 1}`;
    else frogText.textContent = 'Frog: —';
    const filled = (latest?.homes || []).filter(h => h.occupied).length;
    homesText.textContent = `Homes: ${filled}/5` + (latest?.goalHome ? ` · Goal ${latest.goalHome}` : '');
    if (latest?.levelChanged) detail.textContent = `Level ${latest.level} detected — recalibrating lane speeds.`;
    confidenceText.textContent = latest?.confidence != null ? `Vision: ${Math.round(latest.confidence * 100)}%` : 'Vision: —';
    draw();
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'FROGGER_HUD') return;
    const payload = message.payload || {};
    if (payload.status) status = payload.status;
    if (payload.type === 'reset') {
      latest = null;
      showBoxes = !!payload.boxes;
    }
    if (payload.type === 'vision') latest = payload;
    if (status.phase === 'idle' || status.phase === 'error') latest = null;
    render();
    if (payload.type === 'vision') respond({ rendered: payload.sequence });
  });
  window.addEventListener('resize', fit, { passive: true });
  fit();
  render();
})();
