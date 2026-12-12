// "Install app": Chrome, Edge and Android fire beforeinstallprompt; iPhone needs Share → Add to Home Screen.
import { useEffect, useState } from 'react';
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

let deferred = null;
const listeners = new Set();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; listeners.forEach((l) => l()); });
  window.addEventListener('appinstalled', () => { deferred = null; listeners.forEach((l) => l()); });
}

/** { canPrompt, ios, installed, prompt() } */
export function useInstall() {
  const [, tick] = useState(0);
  useEffect(() => { const l = () => tick((n) => n + 1); listeners.add(l); return () => listeners.delete(l); }, []);
  return {
    canPrompt: Boolean(deferred),
    ios: isIOS(),
    installed: isStandalone(),
    prompt: async () => {
      if (!deferred) return false;
      deferred.prompt();
      const { outcome } = await deferred.userChoice;
      deferred = null;
      tick((n) => n + 1);
      return outcome === 'accepted';
    },
  };
}
