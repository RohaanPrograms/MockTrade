import { useCallback, useEffect, useRef, useState } from 'react';
import { isActive } from './wake.js';

/**
 * Loads data with loading/error state. `reload({ quiet: true })` keeps showing the old data while
 * refreshing. Responses that arrive after a newer request started are ignored.
 */
export function useResource(loader, deps = []) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const sequence = useRef(0);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(loader, deps);

  const run = useCallback(
    async ({ quiet = false } = {}) => {
      const id = ++sequence.current;
      if (!quiet) setState((s) => ({ ...s, status: 'loading' }));
      try {
        const data = await load();
        if (id === sequence.current) setState({ status: 'ready', data, error: null });
      } catch (error) {
        if (id === sequence.current) setState((s) => ({ status: 'error', data: quiet ? s.data : null, error }));
      }
    },
    [load],
  );

  useEffect(() => {
    run();
  }, [run]);

  return { ...state, loading: state.status === 'loading', reload: run };
}

/**
 * Calls fn every `ms` milliseconds while the component is mounted. On the scale-to-zero deployment it
 * skips ticks while the person is away, so an idle open tab lets every app stop (see wake.js).
 */
export function useInterval(fn, ms) {
  const saved = useRef(fn);
  useEffect(() => {
    saved.current = fn;
  }, [fn]);
  useEffect(() => {
    if (!ms) return undefined;
    const timer = setInterval(() => {
      if (isActive()) saved.current();
    }, ms);
    return () => clearInterval(timer);
  }, [ms]);
}
