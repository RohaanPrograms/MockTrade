/**
 * The signed token lives in this browser tab's session storage (PR2 Section 5.2: "token in the
 * browser session"). Logging out discards it; an expired token is dropped automatically.
 */
import { useSyncExternalStore } from 'react';

const KEY = 'mocktrade.session';
const listeners = new Set();
let session = load();
let notice = null;

function load() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (saved?.token && new Date(saved.expiresAt) > new Date()) return saved;
  } catch {
    // storage unavailable (private mode) or corrupted: start logged out
  }
  return null;
}

function emit() {
  for (const listener of listeners) listener();
}

export function getSession() {
  if (session && new Date(session.expiresAt) <= new Date()) clearSession('Your session expired. Please log in again.');
  return session;
}

export const getToken = () => getSession()?.token ?? null;

export function setSession({ token, expiresAt, user }) {
  session = { token, expiresAt, user };
  notice = null;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // keep the session in memory only
  }
  emit();
}

export function clearSession(message = null) {
  session = null;
  notice = message;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
  emit();
}

/** A message to show on the login page after an automatic logout (e.g. expired token). */
export const takeNotice = () => {
  const message = notice;
  notice = null;
  return message;
};

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useSession() {
  return useSyncExternalStore(subscribe, getSession);
}
