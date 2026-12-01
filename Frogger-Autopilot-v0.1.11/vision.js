/*
 * Pixel-only vision for the Happy Hopper Frogger layout.
 * No OCR, remote service, page DOM inspection, or game internals are used.
 */
(function () {
  'use strict';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const isLime = (r, g, b) => g > 165 && r < 135 && b < 140 && (g - r) > 55 && (g - b) > 55;
  const isYellow = (r, g, b) => r > 160 && g > 160 && b < 125 && (r + b) < g * 1.5;
  const isGreen = (r, g, b) => g > 145 && r < 135 && b < 175;
  const isMagenta = (r, g, b) => r > 140 && b > 100 && g < 140;
  const isOrange = (r, g, b) => r > 120 && g > 42 && g < 190 && b < 150 && r > g * 1.15;
  const isRed = (r, g, b) => r > 155 && g < 82 && b < 90 && r > g * 1.75;
  const isVisibleObjectPixel = (r, g, b) => (r + g + b) > 125 && !(r > 130 && b > 150 && g < 100);

  function findBoard(data, width, height) {
    const yLimit = Math.min(Math.floor(height * 0.22), 280);
    let best = null;
    for (let y = 0; y < yLimit; y++) {
      let runStart = -1;
      let runLength = 0;
      let bestRun = null;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (isLime(data[i], data[i + 1], data[i + 2])) {
          if (runStart < 0) runStart = x;
          runLength++;
        } else {
          if (runLength > 0 && (!bestRun || runLength > bestRun.length)) {
            bestRun = { left: runStart, right: x - 1, length: runLength };
          }
          runStart = -1;
          runLength = 0;
        }
      }
      if (runLength > 0 && (!bestRun || runLength > bestRun.length)) {
        bestRun = { left: runStart, right: width - 1, length: runLength };
      }
      if (bestRun && (!best || bestRun.length > best.length)) best = { ...bestRun, top: y };
    }
    if (!best || best.length < width * 0.24) return null;
    const boardWidth = best.right - best.left + 1;
    const cell = boardWidth / 14;
    if (cell < 18 || cell > height * 0.18) return null;
    const homeY = best.top + cell * 0.98;
    const rowStep = cell;
    const xCenters = Array.from({ length: 13 }, (_, col) => best.left + (col + 1) * cell);
    const yCenters = Array.from({ length: 13 }, (_, row) => homeY + row * rowStep);
    return {
      left: best.left, right: best.right, top: best.top,
      width: boardWidth, cell, rowStep,
      homeY, startY: yCenters[12],
      xCenters, yCenters,
      columns: 13, rows: 13,
      riverRows: [1, 2, 3, 4, 5],
      roadRows: [7, 8, 9, 10, 11]
    };
  }

  function countFeatures(data, width, height, cx, cy, rx, ry) {
    const x0 = clamp(Math.floor(cx - rx), 0, width - 1);
    const x1 = clamp(Math.ceil(cx + rx), 0, width - 1);
    const y0 = clamp(Math.floor(cy - ry), 0, height - 1);
    const y1 = clamp(Math.ceil(cy + ry), 0, height - 1);
    let yellow = 0, green = 0, magenta = 0, orange = 0, red = 0, turquoise = 0;
    for (let y = y0; y <= y1; y++) {
      let i = (y * width + x0) * 4;
      for (let x = x0; x <= x1; x++, i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (isYellow(r, g, b)) yellow++;
        if (isGreen(r, g, b)) green++;
        if (isMagenta(r, g, b)) magenta++;
        if (isOrange(r, g, b)) orange++;
        if (isRed(r, g, b)) red++;
        // Bonus flies have bright cyan wings and orange/red bodies. The
        // crocodile guarding a home is orange/brown without these wings.
        if (b > 118 && g > 110 && r < 145 && b > r * 1.15 && g > r * 1.10) turquoise++;
      }
    }
    return { yellow, green, magenta, orange, red, turquoise };
  }

  function detectFrogs(data, width, height, board) {
    const x0 = Math.max(0, Math.floor(board.left + 3));
    const x1 = Math.min(width - 1, Math.ceil(board.right - 3));
    const y0 = Math.max(0, Math.floor(board.homeY - board.rowStep * 0.45));
    const y1 = Math.min(height - 1, Math.ceil(board.startY + board.rowStep * 0.35));
    const rw = x1 - x0 + 1;
    const rh = y1 - y0 + 1;
    const mask = new Uint8Array(rw * rh);
    for (let y = 0; y < rh; y++) {
      let src = ((y + y0) * width + x0) * 4;
      let dst = y * rw;
      for (let x = 0; x < rw; x++, src += 4) {
        if (isYellow(data[src], data[src + 1], data[src + 2])) mask[dst + x] = 1;
      }
    }

    const visited = new Uint8Array(mask.length);
    const queue = new Int32Array(mask.length);
    const candidates = [];
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || visited[start]) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = rw, minY = rh, maxX = -1, maxY = -1, area = 0;
      while (head < tail) {
        const idx = queue[head++];
        const px = idx % rw;
        const py = (idx / rw) | 0;
        area++;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = py + oy;
          if (ny < 0 || ny >= rh) continue;
          for (let ox = -1; ox <= 1; ox++) {
            if (ox === 0 && oy === 0) continue;
            const nx = px + ox;
            if (nx < 0 || nx >= rw) continue;
            const ni = ny * rw + nx;
            if (mask[ni] && !visited[ni]) {
              visited[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      // Thresholds must scale with the game itself. Hard-coded 65px-cell
      // dimensions caused the player to vanish at alternate browser zooms,
      // particularly after respawning near the left/right edges.
      const sizeScale = clamp(board.cell / 65.5, 0.45, 2.1);
      const areaScale = sizeScale * sizeScale;
      if (area < 140 * areaScale || area > 850 * areaScale ||
          bw < 8 * sizeScale || bw > 38 * sizeScale ||
          bh < 13 * sizeScale || bh > 42 * sizeScale) continue;
      const cx = x0 + (minX + maxX) / 2;
      const cy = y0 + (minY + maxY) / 2;
      const features = countFeatures(data, width, height, cx, cy, Math.max(17, bw * 0.95), Math.max(18, bh * 0.9));
      if (features.green < 70 * areaScale || features.magenta < 14 * areaScale) continue;
      const row = Math.round((cy - board.homeY) / board.rowStep);
      const col = Math.round((cx - board.xCenters[0]) / board.cell);
      if (row < 1 || row > 12 || col < 0 || col > 12) continue;
      const shapeScore = Math.min(1, area / (300 * areaScale)) * 0.15;
      const greenScore = Math.min(1, features.green / (360 * areaScale)) * 0.42;
      const eyeScore = Math.min(1, features.magenta / (65 * areaScale)) * 0.43;
      candidates.push({
        x: cx, y: cy, row, col,
        area, box: { x: x0 + minX, y: y0 + minY, width: bw, height: bh },
        features,
        confidence: Math.min(0.99, shapeScore + greenScore + eyeScore)
      });
    }
    return candidates;
  }

  function chooseFrog(candidates, previousFrog, board, noFrogSince) {
    if (!candidates.length) return null;
    if (previousFrog) {
      const ranked = candidates.map(candidate => {
        const dx = candidate.x - previousFrog.x;
        const dy = candidate.y - previousFrog.y;
        const distance = Math.hypot(dx, dy * 1.12);
        return { candidate, distance };
      }).sort((a, b) => a.distance - b.distance);
      if (ranked[0].distance < board.cell * 2.25) return ranked[0].candidate;
      // The frog disappears on death and reappears at the bottom bank. A
      // stale last-known position must not hide a new frog for 1.45 seconds.
      const recovered = candidates.filter(c => c.confidence >= 0.62);
      if (recovered.length) {
        const starter = recovered.filter(c => c.row === 12).sort((a,b) => b.confidence - a.confidence)[0];
        if (starter && (previousFrog.row <= 10 ||
            (noFrogSince && performance.now() - noFrogSince > 250))) return starter;
        if (noFrogSince && performance.now() - noFrogSince > 400)
          return recovered.sort((a,b) => b.confidence - a.confidence || b.y - a.y)[0];
      }
      return null;
    }
    // When starting mid-round, the living frog is the lower-most non-home frog in this layout.
    return candidates.sort((a, b) => b.y - a.y)[0];
  }

  function detectHomes(data, width, height, board) {
    const result = [];
    for (let i = 0; i < 5; i++) {
      const col = i * 3;
      const x = board.xCenters[col];
      const y = board.homeY;
      const f = countFeatures(data, width, height, x, y, board.cell * 0.38, board.rowStep * 0.42);
      // Scale all thresholds with home/cell size. The former hard-coded
      // 100 yellow pixels could report occupied homes as empty at smaller
      // browser zoom levels, and red/orange flies as crocodiles.
      const scale = Math.pow(board.cell / 65.5, 2);
      const occupied = f.yellow > 90 * scale && f.green > 90 * scale && f.magenta > 12 * scale;
      const bonusFly = !occupied && f.turquoise > 18 * scale && f.orange > 35 * scale;
      const crocodile = !occupied && !bonusFly && f.orange > 70 * scale;
      result.push({ index: i, col, x, y, occupied, bonusFly, crocodile,
        empty: !occupied && !crocodile, features: f });
    }
    return result;
  }

  function extractIntervals(data, width, height, board, row, kind, bridgeX = null) {
    const centerY = board.yCenters[row];
    const halfH = Math.max(8, board.rowStep * 0.36);
    const y0 = clamp(Math.floor(centerY - halfH), 0, height - 1);
    const y1 = clamp(Math.ceil(centerY + halfH), 0, height - 1);
    const counts = new Uint16Array(width);
    for (let y = y0; y <= y1; y++) {
      let i = (y * width + board.left) * 4;
      for (let x = board.left; x <= board.right; x++, i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        let hit = false;
        if (kind === 'log') hit = isOrange(r, g, b);
        else if (kind === 'turtle') hit = isRed(r, g, b);
        else hit = isVisibleObjectPixel(r, g, b);
        if (hit && counts[x] < 65535) counts[x]++;
      }
    }
    // Log color bleeds into red turtle edges after JPEG/video scaling; require
    // a thicker vertical run for orange logs so turtles are not duplicated as crocs.
    const threshold = kind === 'log' ? 8 : 2;
    const raw = [];
    let start = -1, last = -1;
    const mergeGap = Math.max(7, board.cell * 0.12);
    for (let x = board.left; x <= board.right; x++) {
      if (counts[x] >= threshold) {
        if (start < 0) start = x;
        last = x;
      } else if (start >= 0 && x - last > mergeGap && !(kind === 'log' && Number.isFinite(bridgeX) && bridgeX >= last && bridgeX <= x && x - last <= board.cell * 0.24)) {
        raw.push({ left: start, right: last, center: (start + last) / 2, width: last - start + 1 });
        start = -1;
        last = -1;
      }
    }
    if (start >= 0) raw.push({ left: start, right: last, center: (start + last) / 2, width: last - start + 1 });
    return raw.filter(o => o.width >= board.cell * (kind === 'traffic' ? 0.22 : 0.35));
  }

  // A turtle group is a single rideable platform for tracking purposes.
  // The frog often covers the red center shell: bridge that occlusion ONLY
  // on the row where a living frog is actually detected. Do not bridge an
  // empty water gap when evaluating a new landing.
  function groupTurtles(shells, board, frogX = null) {
    const sorted = shells.slice().sort((a, b) => a.left - b.left);
    const result = [];
    for (const shell of sorted) {
      const prev = result[result.length - 1];
      const gap = prev ? shell.left - prev.right : Infinity;
      const normalPair = gap <= board.cell * 0.54;
      const frogBridge = Number.isFinite(frogX) && prev && gap <= board.cell * 2.3 &&
        frogX >= prev.right && frogX <= shell.left &&
        frogX - prev.right < board.cell * 1.20 &&
        shell.left - frogX < board.cell * 1.20;
      if (prev && (normalPair || frogBridge)) {
        prev.right = Math.max(prev.right, shell.right);
        prev.center = (prev.left + prev.right) / 2;
        prev.width = prev.right - prev.left + 1;
        prev.shellCount++;
        prev.frogBridge ||= !!frogBridge;
      } else {
        result.push({ ...shell, shellCount: 1, frogBridge: false });
      }
    }
    // A red blob spanning almost the entire river cannot be assumed to be a
    // turtle group, and a tiny sliver at the screen edge cannot bear a hop.
    return result.filter(o => o.width >= board.cell * 0.40 && o.width < board.width * 0.62);
  }

  function addMotion(current, previous, dt, board) {
    // Match each prior sprite to at most one current sprite. Reusing one old
    // object for several current objects produced implausible car speeds.
    const used = new Set();
    return current.map(obj => {
      let best = null, bestIndex = -1;
      for (let i = 0; i < (previous?.length || 0); i++) {
        if (used.has(i)) continue;
        const old = previous[i];
        if (old.kind && obj.kind && old.kind !== obj.kind) continue;
        let dx = obj.center - old.center;
        if (dx > board.width / 2) dx -= board.width;
        if (dx < -board.width / 2) dx += board.width;
        const score = Math.abs(dx) + Math.abs(obj.width - old.width) * 0.23;
        if (!best || score < best.score) { best = { old, dx, score }; bestIndex = i; }
      }
      const maxShift = Math.max(board.cell * 0.40, Math.min(260 * dt + board.cell * 0.28, board.cell * 1.7));
      const matched = !!best && Math.abs(best.dx) <= maxShift &&
        Math.abs(obj.width - best.old.width) < board.cell * 1.3;
      if (matched) used.add(bestIndex);
      const instant = matched && dt > 0 ? clamp(best.dx / dt, -260, 260) : 0;
      // Faster captures may show the same integer sprite coordinate in
      // consecutive frames. The old code converted each zero-pixel change to
      // a sudden zero velocity, causing road predictions to lose confidence.
      // A short (~120ms) velocity EMA retains motion between quantized frames,
      // yet converges toward zero if an object genuinely stops.
      const alpha = Math.min(0.70, Math.max(0.14, dt / 0.12));
      const velocity = matched && (best.old.stability || 0) >= 2
        ? clamp((best.old.velocity || 0) * (1 - alpha) + instant * alpha, -260, 260)
        : instant;
      const stability = matched ? Math.min(20, (best.old.stability || 1) + 1) : 1;
      return { ...obj, velocity, stability, matched };
    });
  }

  function findTextLikeGreen(data, width, height, board) {
    const x0 = Math.floor(board.left + board.width * 0.18);
    const x1 = Math.floor(board.left + board.width * 0.82);
    const y0 = Math.floor(board.homeY + board.rowStep * 3.0);
    const y1 = Math.min(height - 1, Math.floor(board.homeY + board.rowStep * 8.3));
    let best = null;
    let rows = [];
    for (let y = y0; y <= y1; y++) {
      let count = 0, minX = width, maxX = -1;
      let i = (y * width + x0) * 4;
      for (let x = x0; x <= x1; x++, i += 4) {
        if (isLime(data[i], data[i + 1], data[i + 2])) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
      if (count >= 8 && maxX - minX >= board.cell * 1.5) rows.push({ y, count, minX, maxX });
    }
    if (!rows.length) return null;
    // Group adjacent scanlines; moving sprites don't usually create this wide a word-shaped band.
    let groups = [];
    let group = [rows[0]];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].y - rows[i - 1].y <= 3) group.push(rows[i]);
      else { groups.push(group); group = [rows[i]]; }
    }
    groups.push(group);
    for (const g of groups) {
      const minX = Math.min(...g.map(r => r.minX));
      const maxX = Math.max(...g.map(r => r.maxX));
      const minY = g[0].y;
      const maxY = g[g.length - 1].y;
      const count = g.reduce((sum, r) => sum + r.count, 0);
      const span = maxX - minX;
      if (count > 90 && span > board.cell * 2.1 && maxY - minY < board.rowStep * 0.9) {
        const score = count + span * 0.4;
        if (!best || score > best.score) best = { score, x: (minX + maxX) / 2, y: (minY + maxY) / 2, box: { left: minX, right: maxX, top: minY, bottom: maxY } };
      }
    }
    return best;
  }

  // In the title scene, the large green FROGGER logo fills the upper-middle
  // area. Require BOTH the logo and the smaller PLAY GAME label before
  // clicking; this avoids clicking arbitrary green sprites during gameplay.
  function titleAction(data, width, height, board) {
    const x0 = Math.floor(board.left + board.width * 0.07);
    const x1 = Math.min(width - 1, Math.floor(board.right - board.width * 0.07));
    const y0 = Math.max(0, Math.floor(board.homeY + board.rowStep * 1.35));
    const y1 = Math.min(height - 1, Math.floor(board.homeY + board.rowStep * 4.40));
    let green = 0, sampled = 0;
    for (let y = y0; y <= y1; y += 3) {
      for (let x = x0; x <= x1; x += 3) {
        const i = (y * width + x) * 4;
        sampled++;
        if (isLime(data[i], data[i + 1], data[i + 2])) green++;
      }
    }
    if (sampled < 100 || green / sampled < 0.075) return null;
    const text = findTextLikeGreen(data, width, height, board);
    const expectedY = board.homeY + board.rowStep * 7.05;
    if (!text || Math.abs(text.x - (board.left + board.right) / 2) > board.width * 0.20 ||
        Math.abs(text.y - expectedY) > board.cell * 0.62 ||
        text.box.right - text.box.left < board.cell * 2.0) return null;
    return { action: 'play-again', x: text.x, y: text.y, confidence: 0.98, box: text.box };
  }

  function detectScreenAction(data, width, height, board, frogCandidates, noFrogDuration) {
    // Name-entry prompt: bright red instruction at left + a bright-green OK on the right.
    const promptY0 = Math.floor(board.homeY + board.rowStep * 5.7);
    const promptY1 = Math.min(height - 1, Math.floor(board.homeY + board.rowStep * 6.8));
    const redX1 = Math.floor(board.left + board.width * 0.40);
    let redCount = 0;
    for (let y = promptY0; y <= promptY1; y++) {
      let i = (y * width + board.left) * 4;
      for (let x = board.left; x <= redX1; x++, i += 4) {
        if (data[i] > 145 && data[i + 1] < 105 && data[i + 2] < 115) redCount++;
      }
    }
    const okX0 = Math.floor(board.left + board.width * 0.87);
    const okX1 = board.right;
    let okCount = 0, okMinX = width, okMaxX = -1, okMinY = height, okMaxY = -1;
    for (let y = promptY0; y <= promptY1; y++) {
      let i = (y * width + okX0) * 4;
      for (let x = okX0; x <= okX1; x++, i += 4) {
        if (isLime(data[i], data[i + 1], data[i + 2])) {
          okCount++;
          okMinX = Math.min(okMinX, x); okMaxX = Math.max(okMaxX, x);
          okMinY = Math.min(okMinY, y); okMaxY = Math.max(okMaxY, y);
        }
      }
    }
    // Pixel counts scale with capture resolution. An earlier fixed threshold
    // missed the OK screen at 960x540 even when its button was visible.
    const pixelScale = Math.pow(board.cell / 64.1, 2);
    if (redCount > 1500 * pixelScale && okCount > 250 * pixelScale && okMaxX >= okMinX) {
      return { action: 'name-entry-ok', x: (okMinX + okMaxX) / 2, y: (okMinY + okMaxY) / 2, confidence: 0.92 };
    }
    // Title-scene logo detection does not depend on a previously recorded
    // no-frog timer. That timer is reset by a successful OK click or when
    // a new scene begins, and could otherwise postpone restarts indefinitely.
    const title = titleAction(data, width, height, board);
    if (title && !frogCandidates.length) return title;
    if (frogCandidates.length || noFrogDuration < 1500) return null;
    const text = findTextLikeGreen(data, width, height, board);
    // Without a logo, this may just be bright-green game text or a label
    // on a partially covered board. Do not issue a speculative restart click.
    return null;
  }

  function analyze(imageData, state = {}) {
    const { data, width, height } = imageData;
    const now = performance.now();
    const dt = state.lastAt ? Math.max(0.012, Math.min(0.8, (now - state.lastAt) / 1000)) : 0.16;
    const board = findBoard(data, width, height);
    if (!board) {
      state.lastAt = now;
      return { board: null, frog: null, confidence: 0, pausedReason: 'Waiting: could not confidently locate the green-topped game board.', frameWidth: width, frameHeight: height };
    }

    const candidates = detectFrogs(data, width, height, board);
    const frog = chooseFrog(candidates, state.prevFrog, board, state.noFrogSince);
    if (frog) {
      state.prevFrog = { x: frog.x, y: frog.y, row: frog.row, col: frog.col };
      state.noFrogSince = null;
    } else if (!state.noFrogSince) {
      state.noFrogSince = now;
    }
    const noFrogDuration = state.noFrogSince ? now - state.noFrogSince : 0;
    const homes = detectHomes(data, width, height, board);

    const lanes = [];
    const previous = state.previousLanes || {};
    const laneSamples = state.laneSamples ||= {};
    for (const row of [...board.riverRows, ...board.roadRows]) {
      laneSamples[row] = Math.min(100, (laneSamples[row] || 0) + 1);
    }
    for (const row of board.riverRows) {
      const logs = extractIntervals(data, width, height, board, row, 'log', frog?.row === row ? frog.x : null);
      const turtles = groupTurtles(extractIntervals(data, width, height, board, row, 'turtle'),
        board, frog?.row === row ? frog.x : null);
      const raw = [
        ...logs.map(o => ({ ...o, kind: o.width >= board.cell * 1.8 ? 'log' : 'crocodile' })),
        ...turtles.map(o => ({ ...o, kind: 'turtle' }))
      ];
      const old = previous['r' + row] || [];
      const tracked = addMotion(raw, old, dt, board).map(o => ({
        ...o,
        safe: o.kind === 'log' || (o.kind === 'turtle' && o.stability >= 3),
        row
      }));
      const oldFlow = state.riverFlows?.[row] ?? 0;
      const measured = tracked.filter(o => o.matched && o.stability >= 3 &&
        Math.abs(o.velocity) >= 25 && Math.abs(o.velocity) <= 260)
        .sort((a, b) => a.velocity - b.velocity);
      const mid = measured.length ? measured[Math.floor(measured.length / 2)].velocity : oldFlow;
      const flowVelocity = Math.abs(oldFlow) > 15 ? oldFlow * 0.30 + mid * 0.70 : mid;
      (state.riverFlows ||= {})[row] = flowVelocity;
      lanes.push({ row, type: 'river', flowVelocity, samples: laneSamples[row],
        motionConfidence: measured.length ? Math.min(1, measured.length / 2) : 0,
        objects: tracked });
    }
    for (const row of board.roadRows) {
      // The frog has brightly colored, visible pixels and is otherwise
      // mistaken for a small vehicle in its OWN traffic lane. It then appears
      // to be colliding with itself, causing pointless emergency retreats.
      // Suppress only the tight, frog-centered, frog-sized interval; a wider
      // merged vehicle/frog shape is deliberately left in the hazard model.
      const raw = extractIntervals(data, width, height, board, row, 'traffic')
        .filter(o => !(frog && frog.row === row &&
          Math.abs(o.center - frog.x) < board.cell * 0.13 &&
          o.width <= board.cell * 0.84))
        .map(o => ({ ...o, kind: 'vehicle' }));
      const old = previous['r' + row] || [];
      const tracked = addMotion(raw, old, dt, board).map(o => ({ ...o, safe: false, row }));
      const oldFlow = state.roadFlows?.[row] ?? 0;
      const measured = tracked.filter(o => o.matched && o.stability >= 3 &&
        Math.abs(o.velocity) >= 20 && Math.abs(o.velocity) <= 260)
        .sort((a,b) => a.velocity - b.velocity);
      const mid = measured.length ? measured[Math.floor(measured.length / 2)].velocity : oldFlow;
      const flowVelocity = Math.abs(oldFlow) > 15 ? oldFlow * 0.4 + mid * 0.6 : mid;
      (state.roadFlows ||= {})[row] = flowVelocity;
      lanes.push({ row, type: 'road', flowVelocity, samples: laneSamples[row],
        motionConfidence: measured.length ? Math.min(1, measured.length / 2) : 0,
        objects: tracked });
    }
    const nextPrevious = {};
    for (const lane of lanes) nextPrevious['r' + lane.row] = lane.objects.map(o => ({ ...o }));
    state.previousLanes = nextPrevious;
    state.lastAt = now;

    const screen = detectScreenAction(data, width, height, board, candidates, noFrogDuration);
    let confidence = board.width > width * 0.25 ? 0.72 : 0.55;
    if (frog) confidence = Math.min(0.99, 0.52 + frog.confidence * 0.42);
    if (screen?.action === 'name-entry-ok') confidence = 0.94;

    return {
      frameWidth: width,
      frameHeight: height,
      board,
      frog,
      frogCandidates: candidates.map(c => ({ x: c.x, y: c.y, row: c.row, col: c.col, confidence: c.confidence })),
      homes,
      lanes,
      screen,
      confidence,
      noFrogDuration
    };
  }

  globalThis.FrogVision = { analyze };
})();
