/** A tiny hash router: #/stocks/AAPL?x=1 -> { path: '/stocks/AAPL', params: { x: '1' } }. */
import { useSyncExternalStore } from 'react';

function read() {
  const hash = window.location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = hash.split('?');
  return { path: path || '/', params: Object.fromEntries(new URLSearchParams(query)), href: hash };
}

let current = read();
const listeners = new Set();
window.addEventListener('hashchange', () => {
  current = read();
  window.scrollTo(0, 0);
  for (const listener of listeners) listener();
});

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useRoute = () => useSyncExternalStore(subscribe, () => current);

export function navigate(to) {
  window.location.hash = to;
}

export function Link({ to, children, ...props }) {
  return (
    <a href={`#${to}`} {...props}>
      {children}
    </a>
  );
}
