import { useState } from 'react';
import { useInstall } from '../lib/install.js';
import { toast } from '../lib/toast.js';
import { Sheet } from './ui.jsx';

/** "Install the app" button, with steps for browsers that can't install in one tap. */
export function AppOnPhone({ compact = false }) {
  const install = useInstall();
  const [howTo, setHowTo] = useState(false);

  const doInstall = async () => {
    if (install.canPrompt) { if (await install.prompt()) toast('Evenly is on your home screen'); }
    else setHowTo(true);
  };

  if (install.installed) return null;

  return (
    <div className={`app-on-phone ${compact ? 'compact' : ''}`}>
      <button className="btn block" onClick={doInstall}>
        <span aria-hidden="true">⬇</span> Install the app (free)
      </button>

      <Sheet open={howTo} onClose={() => setHowTo(false)} title="Install Evenly">
        <div className="howto">
          {install.ios ? (
            <ol>
              <li>Open this page in <strong>Safari</strong>.</li>
              <li>Tap the <strong>Share</strong> button <span aria-hidden="true">⎋</span> at the bottom of the screen.</li>
              <li>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
            </ol>
          ) : (
            <ol>
              <li>Open the browser menu (<strong>⋮</strong> in Chrome, <strong>…</strong> in Edge).</li>
              <li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
            </ol>
          )}
          <p className="hint">It’s free and takes no storage space worth mentioning. It opens full-screen like a normal app and always stays up to date.</p>
          <div className="row">
            <input readOnly value={window.location.origin} onFocus={(e) => e.target.select()} aria-label="App link" />
            <button className="btn" onClick={async () => {
              try { await navigator.clipboard.writeText(window.location.origin); toast('Link copied'); } catch { /* ignore */ }
            }}>Copy link</button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}
