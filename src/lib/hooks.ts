import { useEffect, useState, useSyncExternalStore } from 'react';

/** Returns the value once it has stopped changing, so typing does not send a request per key. */
export function useDebounced<T>(value: T, delay = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

// Keep in step with the phone breakpoint in index.css.
const phone = window.matchMedia('(max-width: 767px)');

export function useIsPhone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      phone.addEventListener('change', onChange);
      return () => phone.removeEventListener('change', onChange);
    },
    () => phone.matches
  );
}
