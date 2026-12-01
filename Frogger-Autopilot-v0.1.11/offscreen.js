'use strict';

const video = document.getElementById('capture');
const canvas = document.getElementById('work');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const SAMPLE_MS = 16; // Target every 60 Hz video frame when the computer can sustain it.
const CALLBACK_GRACE_MS = 110; // Recover promptly if the hidden video callback stalls.
let capture = null;

function send(s, type, data = {}) {
  return chrome.runtime.sendMessage({ ...data, type, id: s.id });
}
function note(s, reason) {
  const now = performance.now();
  if (capture !== s || now - s.lastNoteAt < 1000) return;
  s.lastNoteAt = now;
  void send(s, 'CAPTURE_NOTE', { reason, analyzed: s.analyzed }).catch(() => {});
}

async function startCapture(id, streamId) {
  stopCapture();
  const s = { id, state: {}, sequence: 0, analyzed: 0, processedAt: -Infinity, lastNoteAt: -Infinity,
    startedAt: performance.now(), lastCallbackAt: performance.now(), lastMediaTime: -Infinity, lastClickAt: -Infinity, retryAt: 0, busy: false, outboundBusy: false, costMs: 0, targetSampleMs: SAMPLE_MS, frameCount: 0, frameFps: 0, fpsSince: performance.now(), fpsFrames: 0 };
  capture = s;
  let timeout;
  try {
    const initialize = async () => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }
      });
      if (capture !== s) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error('Capture was cancelled.');
      }
      s.stream = stream;
      s.track = stream.getVideoTracks()[0];
      if (!s.track) throw new Error('Chrome returned no video track.');
      s.track.addEventListener('ended', () => {
        if (capture === s) void send(s, 'CAPTURE_ENDED').catch(() => {});
      }, { once: true });
      video.srcObject = stream;
      await video.play();
    };
    await Promise.race([initialize(), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Timed out opening the tab video stream.')), 7000);
    })]);
    if (capture !== s) throw new Error('Capture was cancelled.');
    const onFrame = () => {
      if (capture !== s) return;
      // Use the same timebase for callbacks and polling to avoid double sampling.
      s.lastCallbackAt = performance.now();
      void sample(s, 'video callback');
      scheduleCallback();
    };
    const scheduleCallback = () => {
      try { s.frameHandle = video.requestVideoFrameCallback?.(onFrame); } catch (_) {}
    };
    scheduleCallback();
    // A supported callback can still stall in a hidden document. The timer
    // stays armed and only samples when the media clock has advanced.
    s.timer = setInterval(() => {
      if (s.track.readyState === 'ended') return;
      const now = performance.now();
      if (now - s.lastCallbackAt >= CALLBACK_GRACE_MS) void sample(s, 'timer fallback');
      if (now - Math.max(s.processedAt, s.startedAt) > 1800) {
        note(s, 'Capture is active, but the video has not supplied a fresh frame. No new input will be sent.');
      }
    }, SAMPLE_MS);
  } catch (err) {
    if (capture === s) stopCapture();
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function stopCapture() {
  const s = capture;
  capture = null;
  if (!s) return;
  clearInterval(s.timer);
  if (s.frameHandle != null) video.cancelVideoFrameCallback?.(s.frameHandle);
  s.stream?.getTracks().forEach(track => track.stop());
  video.srcObject = null;
}

// During horizontal movement on a moving platform, subtract the platform's
// travel before interpreting the frog's displacement as a successful hop.
function signedWrapDx(dx, board) {
  const span = board.width;
  return ((dx + span * 1.5) % span + span) % span - span / 2;
}
function supportVelocity(vision) {
  const frog = vision.frog;
  if (!frog || frog.row < 1 || frog.row > 5) return 0;
  const lane = vision.lanes?.find(l => l.row === frog.row);
  if (!lane) return 0;
  const candidates = (lane.objects || []).filter(o =>
    (o.kind === 'log' || o.kind === 'turtle') &&
    frog.x >= o.left - vision.board.cell * 0.28 && frog.x <= o.right + vision.board.cell * 0.28);
  candidates.sort((a, b) => Math.abs(a.center - frog.x) - Math.abs(b.center - frog.x));
  return candidates[0]?.velocity || 0;
}
function hopConfirmed(move, vision, now) {
  const frog = vision.frog;
  if (!frog || !vision.board) return false;
  const { board } = vision;
  const expectedRow = move.row + (move.key === 'ArrowUp' ? -1 : move.key === 'ArrowDown' ? 1 : 0);
  if (move.key === 'ArrowUp' || move.key === 'ArrowDown') {
    // A river drift across a column is not evidence of an up/down keypress.
    return frog.row === expectedRow;
  }
  if (frog.row !== move.row) return false;
  const direction = move.key === 'ArrowRight' ? 1 : -1;
  const elapsed = Math.max(0, (now - move.at) / 1000);
  // Static banks/roads offer an unambiguous column change. Let the grid
  // confirm sideways hops even when pixel centers wobble during animation.
  if (move.row >= 6) {
    return direction * (frog.col - move.col) >= 1 ||
      direction * (frog.x - move.x) >= board.cell * 0.55;
  }
  // On moving river platforms a column change ALONE is not proof: a log can
  // carry the frog across a column boundary. Remove estimated platform drift.
  const expectedDrift = Math.max(-board.cell * 1.9, Math.min(board.cell * 1.9,
    (move.driftVelocity || 0) * elapsed));
  // Unlike sprites, a riding frog never teleports across the board edge.
  // Wrapping its measured delta can incorrectly confirm a failed hop.
  const corrected = frog.x - move.x - expectedDrift;
  return direction * corrected >= board.cell * 0.48 &&
    Math.abs(corrected - direction * board.cell) <= board.cell * 0.8;
}


// The home grid is a separate long-lived objective from any single hop.
// Preserve a selected home while drifting; reset only on a confirmed fill
// or a credible next-level transition. Never inspect game internals.
function trackProgress(s, vision, now) {
  const homes = vision.homes;
  if (!Array.isArray(homes) || homes.length !== 5) return;
  const p = s.progress ||= { level: 1, targetHomeIndex: null, maxFilled: 0, fullStreak: 0, sawFull: false,
    clearStreak: 0, lastHomeAttempt: null, sawNameEntry: false };
  const filled = homes.filter(h => h.occupied).length;
  if (vision.screen?.action === 'name-entry-ok') p.sawNameEntry = true;
  if (filled === 5) { p.fullStreak++; p.sawFull = true; }
  else p.fullStreak = 0;
  if (filled > p.maxFilled) p.maxFilled = filled;
  if (p.targetHomeIndex != null && homes[p.targetHomeIndex]?.occupied) p.targetHomeIndex = null;
  const recentFifthAttempt = p.lastHomeAttempt && p.lastHomeAttempt.beforeFilled >= 4 &&
    now - p.lastHomeAttempt.at < 6000;
  const transitionExpected = p.sawFull ||
    (recentFifthAttempt && !p.sawNameEntry);
  if (filled === 0 && p.maxFilled >= 4 && transitionExpected) p.clearStreak++;
  else p.clearStreak = 0;
  if (p.clearStreak >= 3 && vision.frog && vision.frog.row >= 10) {
    p.level++;
    p.targetHomeIndex = null;
    p.maxFilled = 0;
    p.fullStreak = 0;
    p.sawFull = false;
    p.clearStreak = 0;
    p.lastHomeAttempt = null;
    p.sawNameEntry = false;
    s.pending = null;
    s.lastConfirmed = null;
    s.failedConfirmations = 0;
    s.retryAt = Math.max(s.retryAt || 0, now + 95);
    // The game gets faster each level; discard stale velocity estimates.
    s.state.previousLanes = {};
    s.state.riverFlows = {};
    s.state.roadFlows = {};
    s.state.laneSamples = {};
    vision.levelChanged = true;
  }
  vision.level = p.level;
  vision.filledHomes = filled;
  vision.goalHome = p.targetHomeIndex == null ? null : p.targetHomeIndex + 1;
}

function decide(s, vision, now) {
  trackProgress(s, vision, now);
  if (s.awaitingRestart && !vision.screen && vision.frog && vision.frog.row >= 10) {
    // The new gameplay frame, rather than mouse-gesture acknowledgment,
    // confirms the restart actually happened. Reset score/level estimates
    // only after this transition; otherwise an ignored click destroys state.
    s.awaitingRestart = false;
    s.progress = null;
    s.menu = null;
    s.pending = null;
    s.lastConfirmed = null;
    s.failedConfirmations = 0;
    s.inputBlocked = null;
    s.state.previousLanes = {};
    s.state.riverFlows = {};
    s.state.roadFlows = {};
    s.state.laneSamples = {};
    s.retryAt = now + 135;
    trackProgress(s, vision, now);
    vision.decision = {reason:'New round visually confirmed; resetting velocity estimates.'};
    return;
  }
  // A failed hop-confirmation sequence is recoverable once a definite game
  // menu appears. Hard debugger/capture errors still require manual restart.
  if (s.inputBlocked && vision.screen?.confidence >= 0.90 &&
      s.inputBlocked.startsWith('Three hops could not be confirmed.')) {
    s.inputBlocked = null;
    s.failedConfirmations = 0;
  }
  if (s.inputBlocked) { vision.pausedReason = s.inputBlocked; return; }
  const frog = vision.frog;
  // State transitions take priority over any old hop confirmation. Require
  // consecutive frames before clicking, and wait for the visible screen to
  // change rather than blindly clicking the last known coordinates.
  const menuAction = vision.screen?.confidence >= 0.90 ? vision.screen.action : null;
  if (menuAction) {
    if (!s.menu || s.menu.action !== menuAction) {
      s.menu = { action: menuAction, seen: 1, at: now };
    } else s.menu.seen++;
    s.pending = null;
    if (s.menu.seen >= 2 && now - s.lastClickAt >= 1250 &&
        now >= (s.retryAt || 0)) {
      const { x, y } = vision.screen;
      vision.decision = { reason: `Automatic restart: clicking ${menuAction} after visual confirmation.` };
      return { type: 'GAME_CLICK_REQUEST', x, y, reason: menuAction,
        frameWidth: vision.frameWidth, frameHeight: vision.frameHeight };
    }
    vision.decision = { reason: s.clickFailure ?
      `Restart input blocked: ${s.clickFailure}` :
      `Automatic restart: verifying ${menuAction} screen.` };
    return;
  }
  if (s.menu) s.menu = null;
  const move = s.pending;
  if (move) {
    // Input confirmation must never immobilize the bot for 850ms while its
    // river platform carries the frog into a lethal edge. After a delivered
    // input has had time to animate, cancel the stale confirmation and replan
    // an emergency escape using the newest video frame.
    const riverRow = frog && frog.row >= 1 && frog.row <= 5;
    const lane = riverRow && vision.lanes?.find(l => l.row === frog.row);
    const v = riverRow ? (supportVelocity(vision) || lane?.flowVelocity || 0) : 0;
    const edge = v > 15 ? vision.board.right - vision.board.cell * 0.68 :
      v < -15 ? vision.board.left + vision.board.cell * 0.68 : frog?.x;
    const secondsLeft = Math.abs(v) > 15 ? (edge - frog.x) / v : Infinity;
    if (riverRow && secondsLeft < 0.85 && now - move.at > 120) {
      s.pending = null;
      s.failedConfirmations = 0;
      s.retryAt = Math.min(s.retryAt || 0, now + 12);
      vision.decision = { reason: 'Emergency river edge: replacing stale hop confirmation with a fresh plan.' };
    } else if (move.key === 'ArrowUp' && move.row === 1 &&
        ((vision.homes || []).some((h, i) => i === move.targetHomeIndex && h.occupied) ||
         (frog && frog.row === 12 && now - move.at > 180))) {
      // A successful home hop removes the player frog; row 0 has no normal
      // player sprite to confirm. Respawn or the occupied slot confirms it.
      s.pending = null;
      s.failedConfirmations = 0;
      s.retryAt = Math.max(s.retryAt || 0, now + 65);
    } else if (frog && frog.row === 12 && move.row <= 10 && now - move.at > 170) {
      // Respawn after a death: an old hop must never hold the controller for
      // its entire timeout while the new frog waits at the starting bank.
      s.pending = null;
      s.lastConfirmed = null;
      s.failedConfirmations = 0;
      s.retryAt = Math.max(s.retryAt || 0, now + 95);
      vision.decision = { reason: 'New frog at starting bank; recalibrating traffic before moving.' };
      return;
    } else if (hopConfirmed(move, vision, now)) {
      s.pending = null;
      s.failedConfirmations = 0;
      s.lastConfirmed = { key: move.key, row: frog.row, col: frog.col, at: now };
      s.retryAt = Math.max(s.retryAt || 0, now + 14);
    } else if (!frog && vision.noFrogDuration > 1450) {
      s.pending = null; // Frog died or a new round started; never spam input.
      s.lastConfirmed = null;
    } else if (now - move.at > (move.row >= 1 && move.row <= 5 ? 430 : 700) && frog) {
      // A sideways hop can be real but difficult to recognize on a moving
      // platform. Reobserve, then replan rather than freezing forever.
      s.pending = null;
      s.failedConfirmations = (s.failedConfirmations || 0) + 1;
      if (s.failedConfirmations >= 3) {
        s.inputBlocked = 'Three hops could not be confirmed. Stop and Start after checking game focus.';
        vision.pausedReason = s.inputBlocked;
        return;
      }
      s.retryAt = Math.max(s.retryAt || 0, now + 95);
      vision.decision = { reason: 'Hop confirmation uncertain; recalibrating before the next move.' };
      return;
    } else {
      vision.decision = { reason: 'Confirming ' + move.key + ' from a new video frame.' };
      return;
    }
  }
  if (vision.pausedReason) return;
  if (!frog) {
    vision.decision = { reason: 'No player frog detected. No input will be sent.' };
    return;
  }
  if (now < (s.retryAt || 0)) {
    vision.decision = { reason: s.retryReason || 'Waiting for the next permitted hop.' };
    return;
  }
  s.retryReason = null;
  const decision = FrogStrategy.chooseMove(vision, {
    lastConfirmed: s.lastConfirmed, now,
    targetHomeIndex: s.progress?.targetHomeIndex
  });
  vision.decision = decision;
  if (decision.targetHome != null) {
    s.progress.targetHomeIndex = decision.targetHome - 1;
    vision.goalHome = decision.targetHome;
  }
  if (decision.key && decision.confidence >= 0.62) {
    return { type: 'MOVE_REQUEST', key: decision.key,
      targetHomeIndex: s.progress?.targetHomeIndex ?? null,
      homeArrivalAttempt: decision.destination?.row === 0 && vision.frog.row === 1,
      filledBefore: s.progress.maxFilled };
  }
}

// Send at most one input decision at a time. Capture and pixel-tracking keep
// running while Chrome is holding/releasing a key; otherwise the old worker
// skipped ~one key-hold + roundtrip worth of frames on EVERY hop.
async function dispatchAnalyzedFrame(s, mode, vision, input, sequence) {
  try {
    const ack = await send(s, 'VISION_UPDATE', {
      sequence, mode, vision, framesAnalyzed: s.frameCount,
      frameFps: s.frameFps, visionCostMs: Math.round(s.costMs * 10) / 10
    });
    if (capture !== s) return;
    if (!ack?.ok) {
      note(s, 'A frame was analyzed, but Chrome did not acknowledge it. Input is paused.');
      return;
    }
    if (!input || !ack.ready) return;
    let result;
    try { result = await send(s, input.type, { ...input, sequence }); }
    catch (_) {
      if (capture === s) s.inputBlocked = 'No reply from Chrome input. Stop and Start to reconnect.';
      return;
    }
    if (capture !== s) return;
    if (result?.ok) {
      if (input.type === 'MOVE_REQUEST') {
        if (input.homeArrivalAttempt) {
          s.progress.lastHomeAttempt = { at: performance.now(),
            beforeFilled: input.filledBefore, index: input.targetHomeIndex };
        }
        s.pending = { row: vision.frog.row, col: vision.frog.col, x: vision.frog.x,
          key: input.key, at: performance.now(), driftVelocity: supportVelocity(vision),
          targetHomeIndex: input.targetHomeIndex };
      } else {
        s.lastClickAt = performance.now();
        s.clickFailure = null;
        if (input.reason !== 'name-entry-ok') s.awaitingRestart = true;
        // Do not reset image tracking until the menu actually disappears.
        // A debugger mouse gesture being delivered is not proof the game
        // accepted it; keep comparing screen pixels and retry if needed.
        s.lastConfirmed = null;
        s.pending = null;
        s.retryAt = Math.max(s.retryAt || 0, performance.now() + 90);
      }
    } else if (result?.retry) {
      s.retryAt = performance.now() + Math.max(25, Math.min(280, result.retryInMs ?? 70));
      s.retryReason = result.reason;
      if (input.type === 'GAME_CLICK_REQUEST') s.clickFailure = result.reason;
    } else {
      s.inputBlocked = result?.reason || 'Input was not acknowledged. Stop and Start to reconnect.';
    }
  } catch (err) {
    note(s, 'Frame delivery failed. ' + (err?.message || String(err)));
  } finally {
    // Always clear the gate, including lost or rejected debugger replies.
    if (capture === s) s.outboundBusy = false;
  }
}

function sample(s, mode) {
  const now = performance.now();
  const time = video.currentTime;
  if (capture !== s || s.busy || now - s.processedAt < (s.targetSampleMs || SAMPLE_MS) - 1 ||
      s.track.muted || s.track.readyState !== 'live' || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      !Number.isFinite(time) || time <= s.lastMediaTime) return;
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return;
  s.busy = true;
  s.lastMediaTime = time;
  s.processedAt = now;
  const cpuStart = performance.now();
  try {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      s.state = {};
      s.pending = null;
    }
    ctx.drawImage(video, 0, 0, width, height);
    const vision = FrogVision.analyze(ctx.getImageData(0, 0, width, height), s.state);
    s.frameCount++;
    s.fpsFrames++;
    const elapsed = performance.now() - s.fpsSince;
    if (elapsed >= 1000) {
      s.frameFps = Math.round(s.fpsFrames * 1000 / elapsed);
      s.fpsSince = performance.now();
      s.fpsFrames = 0;
    }
    // Keep the motion estimates current even while an input command is in
    // flight, but do NOT issue another command or advance a stale decision.
    // No newer VISION_UPDATE is sent during that command: its frame sequence
    // must still match the debugger's fresh-frame safety check.
    if (s.outboundBusy) return;
    const input = decide(s, vision, now);
    const sequence = ++s.sequence;
    s.analyzed = s.frameCount;
    s.outboundBusy = true;
    void dispatchAnalyzedFrame(s, mode, vision, input, sequence);
  } catch (err) {
    note(s, 'Frame processing failed. ' + (err?.message || String(err)));
  } finally {
    const cpuMs = performance.now() - cpuStart;
    s.costMs = s.costMs ? s.costMs * 0.85 + cpuMs * 0.15 : cpuMs;
    // Do not steal the game's rendering time on slower computers. Full
    // source-rate sampling is permitted when vision is inexpensive.
    s.targetSampleMs = s.costMs > 18 ? 42 : s.costMs > 10 ? 28 : SAMPLE_MS;
    s.busy = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'offscreen' || message.type !== 'START_CAPTURE' || sender.id !== chrome.runtime.id) return false;
  startCapture(message.id, message.streamId).then(
    () => respond({ ok: true }), err => respond({ ok: false, error: err?.message || String(err) })
  );
  return true;
});
