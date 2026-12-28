// What registry/speech-worker.ts takes from Transformers.js. An application installs the package, which has 500 MB.
// This site is static, so its preview gets the same version from a CDN, and only after somebody has asked for it.
import { env as theirs } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
export { LogitsProcessor, LogitsProcessorList, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
/** The worker says where the model is. The runtime is on the CDN as well, so the worker must not find the addresses of that. */
export const env = new Proxy(theirs, { get: (target, name) => name === 'backends' ? { onnx: {} } : Reflect.get(target, name) });
