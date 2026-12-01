FROGGER AUTOPILOT — EXPERIMENTAL v0.1.11
=======================================

PURPOSE
A local Chrome Manifest V3 extension for https://happyhopper.org/ that
captures the visible game, estimates movement from pixels, and sends keyboard
and mouse events using Chrome's debugger protocol. It does not contact an
external API or transmit footage. The source is plain JavaScript.

INSTALL / REPLACE v0.1.10
1. Extract this entire ZIP to a normal folder.
2. In Chrome, open chrome://extensions and enable Developer mode.
3. DISABLE every earlier Frogger Autopilot extension. Multiple versions
   interfering with a tab may break keyboard input and capture.
4. Select "Load unpacked" and choose Frogger-Autopilot-v0.1.11 (the folder
   containing manifest.json). Loading the ZIP itself will not work.
5. Open https://happyhopper.org/, refresh the tab with Ctrl+R, and start a
   game. Click the game area to give its embedded game keyboard focus.
6. Close any DevTools window inspecting Happy Hopper; the debugger cannot
   own a tab simultaneously with Chrome DevTools.
7. Click the extension icon and select Start automatic play. Keep the game
   tab and Chrome window in focus. Press Stop in the popup to stop the bot.
8. The in-page HUD should say Frogger v0.1.11.

CHANGES SINCE v0.1.10
- Adds route.js: a seven-decision rolling search over physical positions,
  supported river platforms, motion estimates, and time before an edge.
- Treats waiting as a movement on a river, never a permanent safe state.
- Allows verified retreat off a river platform ONLY when near an edge.
- Prioritizes median staging near col 3 for far-left homes and near col 5
  for the second-left home, rather than beginning at the far-right side.
- Requires a prospective turtle-to-log transfer before leaving the median.
- Requires tighter current and projected alignment before entering a home.
- The original traffic strategy and high-refresh capture loop are preserved.
- Fixes a restart click failure: the previous implementation could reject
  clicks because top-level document.hasFocus() was false when an inner iframe
  owned focus. The new implementation uses selected-tab/window eligibility,
  viewport coordinates, then a mouseMoved/mousePressed/mouseReleased gesture.
- HUD shows CDP restart gestures sent and blocked and the latest status.
- No longer resets game tracking merely because the debugger acknowledged a
  mouse gesture; waits for the actual new game image before resetting.

WHAT THE HUD MEANS
"Automatic restart: clicking play-again" = planner intends a click.
"Mouse gesture sent" = Chrome debugger accepted the command sequence.
Neither means the website actually changed screens. Check that the title or
name-entry screen disappears; failed visual transitions will be retried.
"Click held/blocked" provides the actual input-gate reason.

IMPORTANT LIMITATIONS
- This is NOT a verified perfect or zero-death player. No live Happy Hopper
  run, five-home completion, or post-level transition was possible here.
- A time-expanded planner can still fail because a turtle dives, a log is
  occluded, input latency changes, or the rendered sprite is misclassified.
- The current traffic strategy is unchanged. Some road collisions remain
  possible at higher levels and unmeasured car velocities.
- Chrome's debugger permission is powerful and not domain-restricted by its
  permission model, though this extension checks the Happy Hopper URL before
  attaching. Review the source if sharing with someone else.
- Automatic restarting is expected to retry while a recognized game screen
  remains visible. Whether Happy Hopper accepts the click still needs an
  actual run in your Chrome session.

TESTS
See TEST_REPORT.txt. Tests in /tests are developer checks and are NOT
required for using the extension. Only Chrome (version 116+) is needed to run
it. The tests optionally use Node.js, sharp, and Python/Playwright.

NEXT TEST
1. Try to fill at least one far-left home.
2. Observe whether the frog escapes right-moving logs before the last column.
3. After Game Over, check "restart gestures ... sent/blocked" in the HUD.
   A video of that HUD and the game screen is much more useful than merely
   reporting that the HUD says "clicking".
