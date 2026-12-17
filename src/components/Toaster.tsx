import React, { useEffect, useState } from 'react';

const TOAST_EVENT = 'novus:toast';

export function showError(err: unknown, fallback = 'Something went wrong. Please try again.'): void {
  const message = err instanceof Error && err.message ? err.message : fallback;
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: message }));
}

/** Shows errors, including failed requests that no page handled itself. */
export const Toaster: React.FC = () => {
  const [message, setMessage] = useState('');

  useEffect(() => {
    let timer: number | undefined;
    const onToast = (e: Event) => {
      setMessage((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = window.setTimeout(() => setMessage(''), 6000);
    };
    const onRejection = (e: PromiseRejectionEvent) => showError(e.reason);
    window.addEventListener(TOAST_EVENT, onToast);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(TOAST_EVENT, onToast);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  if (!message) return null;
  return (
    <button
      type="button"
      role="alert"
      onClick={() => setMessage('')}
      className="toast rounded-xl border border-[#E8C1C1] bg-[#FBECEC] px-4 py-3 text-left text-sm font-medium text-[#9E3A3A] shadow-xl"
    >
      {message}
    </button>
  );
};
