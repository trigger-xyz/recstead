import { createRoot } from 'react-dom/client';
import type { RecordingResult } from 'recstead';
import { Composer } from './composer.js';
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

/** The site has no server. This answers where yours would, and sends nothing. */
async function describeRecording({ activeMs, blob }: RecordingResult, signal: AbortSignal): Promise<string> {
  await new Promise<void>((done, stop) => {
    setTimeout(done, 1000);
    signal.addEventListener('abort', () => stop(new Error('Cancelled')));
  });
  return `(Your server would turn this into text: ${blob.name}, ${(activeMs / 1000).toFixed(1)} seconds, ${Math.ceil(blob.size / 1000)} kB.)`;
}

const element = document.getElementById('root');
if (!element) throw new Error('No place for the preview');
const root = createRoot(element);
// For the tests. With ?server the component does what it does in an application: it asks /api/transcribe.
// With &two there are two of them. With #disabled they are disabled, and a change of the address changes that at any time.
const query = new URLSearchParams(location.search);
const render = (): void => {
  const composer = <Composer {...(query.has('server') ? {} : { transcribe: describeRecording })} disabled={location.hash === '#disabled'} />;
  root.render(<>{composer}{query.has('two') && composer}</>);
};
render();
addEventListener('hashchange', render);
