import { createRoot } from 'react-dom/client';
import { RecorderDemo } from './recorder.js';

/** Render the React demo into a page of the site, which is built with Vue. Returns its cleanup. */
export function mount(host: HTMLElement): () => void {
  const root = createRoot(host);
  root.render(<RecorderDemo />);
  return () => root.unmount();
}
