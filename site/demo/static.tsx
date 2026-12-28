import { renderToString } from 'react-dom/server';
import { RecorderDemo } from './recorder.js';

/** The recorder before anybody has touched it, for the built pages. */
export const face = renderToString(<RecorderDemo />);
