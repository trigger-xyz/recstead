import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { RecorderDemo } from './recorder.js';

/** Render the React demo into a page of the site, which is built with Vue. Returns its cleanup. */
export function mount(host: HTMLElement): () => void {
  const root = createRoot(host);
  // The buttons work when this returns.
  flushSync(() => root.render(<RecorderDemo />));
  return () => root.unmount();
}
