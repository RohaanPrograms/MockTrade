/**
 * Scale-to-zero support for the IBM Cloud deployment (config.wake). Every MockTrade app on Code Engine
 * stops when nobody is using MockTrade, so an idle deployment costs nothing; this module starts them
 * again and lets them stop when the person leaves:
 *
 *  - when the page opens, and when the person comes back after being away, it asks the web server to
 *    wake every component (GET /api/wake, see ../waker.js); lookups wait for that first;
 *  - while the person is active (input within `idleAfterMs`, 10 minutes) and the tab is visible, it
 *    repeats the call every `keepAliveMs` (45 s) so no app scales to zero mid-session;
 *  - when the person is away or the tab is hidden, background traffic stops (page polling and the
 *    registry event streams), so Code Engine can scale every app to zero after about a minute.
 *
 * Without config.wake (local development, Docker Compose) everything here is a no-op.
 */
import { useSyncExternalStore } from 'react';
import { config } from './config.js';

export const wakeEnabled = Boolean(config.wake);
const IDLE_AFTER_MS = Number(config.idleAfterMs) || 10 * 60_000;
const KEEPALIVE_MS = Number(config.keepAliveMs) || 45_000;

let state = { active: true, waking: false, visibleWake: false, lastResult: null };
let lastInput = Date.now();
let inFlight = null;
let blocking = null; // the wake that lookups wait for (page load, coming back), not keep-alive pings
const listeners = new Set();

function update(patch) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

/** Wakes every component. `visible` wakes show the banner and hold back lookups until they finish. */
export function wakeServices({ visible = false } = {}) {
  if (!wakeEnabled) return Promise.resolve(null);
  if (!inFlight) {
    update({ waking: true, visibleWake: visible });
    inFlight = fetch('/api/wake', { cache: 'no-store', signal: AbortSignal.timeout(45_000) })
      .then((res) => res.json())
      .catch(() => null)
      .then((result) => {
        inFlight = null;
        blocking = null;
        update({ waking: false, visibleWake: false, lastResult: result });
        return result;
      });
  } else if (visible && !state.visibleWake) {
    update({ visibleWake: true });
  }
  if (visible) blocking = inFlight;
  return inFlight;
}

/** Resolves once the current page-load or welcome-back wake has finished (at once if there is none). */
export function whenAwake() {
  return blocking ?? Promise.resolve();
}

/** False while the person is away or the tab is hidden; always true without wake mode. */
export function isActive() {
  return !wakeEnabled || state.active;
}

export function subscribeToWake(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWakeState() {
  return useSyncExternalStore(subscribeToWake, () => state);
}

function checkActivity() {
  const active = document.visibilityState === 'visible' && Date.now() - lastInput < IDLE_AFTER_MS;
  if (active === state.active) return;
  update({ active });
  if (active) wakeServices({ visible: true }); // welcome back: the apps have probably scaled to zero
}

if (wakeEnabled && typeof window !== 'undefined') {
  const noteInput = () => {
    lastInput = Date.now();
    if (!state.active) checkActivity();
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus']) {
    window.addEventListener(type, noteInput, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') lastInput = Date.now();
    checkActivity();
  });
  setInterval(() => {
    checkActivity();
    if (state.active) wakeServices(); // keep-alive
  }, KEEPALIVE_MS);
  wakeServices({ visible: true }); // page load
}
