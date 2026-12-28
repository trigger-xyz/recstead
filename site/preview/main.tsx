import { Activity, Suspense, use } from 'react';
import { createRoot } from 'react-dom/client';
import type { RecordingResult } from 'recstead';
import { Composer } from './composer.js';
import { HandsFree } from './hands-free.js';
import { InBrowser } from './in-browser.js';
import { Messages } from './messages.js';
import './style.css';

// The site shows this page in a frame, and decides whether it is dark. On its own, the system decides.
const site = window.frameElement?.ownerDocument.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = (): void => {
  document.documentElement.classList.toggle('dark', site ? site.classList.contains('dark') : system.matches);
};
applyTheme();
system.addEventListener('change', applyTheme);
if (site) new MutationObserver(applyTheme).observe(site, { attributeFilter: ['class'] });

/** The site has no server. This takes the time that yours would, and sends nothing. */
async function pretend(signal: AbortSignal): Promise<void> {
  await new Promise<void>((done, stop) => {
    setTimeout(done, 1000);
    signal.addEventListener('abort', () => stop(new Error('Cancelled')));
  });
}
async function describeRecording({ activeMs, blob }: RecordingResult, signal: AbortSignal): Promise<string> {
  await pretend(signal);
  return `(Your server would turn this into text: ${blob.name}, ${(activeMs / 1000).toFixed(1)} seconds, ${Math.ceil(blob.size / 1000)} kB.)`;
}
async function post({ blob, mimeType }: RecordingResult, signal: AbortSignal): Promise<void> {
  const response = await fetch('/api/messages', { method: 'POST', headers: { 'Content-Type': mimeType }, body: blob, signal });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
}

const element = document.getElementById('root');
if (!element) throw new Error('No place for the preview');
const root = createRoot(element);
// For the tests. With ?server the components use a server, as in an application. With &two there are two of them, and
// &label is the text on the recorder's Send button. With #disabled they are disabled, and with #hidden they are on a page
// that was left and is kept for a return, as in Next.js. With #waiting something beside them waits for data, and React
// hides them until it is there. A change of the address changes this at any time.
const query = new URLSearchParams(location.search);
const server = query.has('server');
let data: Promise<void> | null = null;
let arrive = (): void => {};
function Data({ from }: { from: Promise<void> | null }) {
  if (from) use(from);
  return null;
}
const render = (): void => {
  const disabled = location.hash === '#disabled';
  if (location.hash === '#waiting') data ??= new Promise(done => { arrive = done; });
  else { arrive(); data = null; }
  const example = query.get('component') === 'voice-recorder'
    ? <Messages deliver={server ? post : (_message, signal) => pretend(signal)} label={query.get('label') ?? 'Send'} disabled={disabled} />
    : query.get('component') === 'use-silence' ? <HandsFree />
    : query.get('component') === 'transcribe-in-browser' ? <InBrowser disabled={disabled} />
    : <Composer {...(server ? {} : { transcribe: describeRecording })} disabled={disabled} />;
  root.render(<Activity mode={location.hash === '#hidden' ? 'hidden' : 'visible'}>
    <Suspense fallback={<p>Loading…</p>}>{example}{query.has('two') && example}<Data from={data} /></Suspense>
  </Activity>);
};
render();
addEventListener('hashchange', render);
