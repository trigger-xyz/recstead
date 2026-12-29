// The library that the preview of speech to text gets from a CDN, as far as registry/speech-worker.ts uses it. The test
// takes the place of the model: it answers a request for each file of the download, and one for each part of a recording.

/** @param {string} path */
async function ask(path) {
  const response = await fetch(`/api/${path}`);
  if (!response.ok) throw new TypeError('Failed to fetch');
  return response.json();
}
/** The worker writes into this where the model is. */
export const env = { remoteHost: '', remotePathTemplate: '', cacheKey: 'transformers-cache', backends: { onnx: {} } };
export class LogitsProcessor {}
export class LogitsProcessorList { push() {} }
/** @param {string} task @param {string} model @param {{ progress_callback: (event: object) => void }} options */
export async function pipeline(task, model, { progress_callback }) {
  const { href } = new URL(env.remotePathTemplate.replace('{model}', model), env.remoteHost);
  for (let count = 1; ; count++) {
    const { progress } = await ask(`model?${new URLSearchParams({ task, model: href })}`);
    const file = `file-${count}`;
    // It keeps every file at once, so the next attempt needs only the others. Some have a version behind their address since 4.4.
    await (await caches.open(env.cacheKey)).put(href + file + (count === 1 ? '?__transformersjs_cache_version=1' : ''), new Response(file));
    progress_callback({ status: 'done', file });
    if (progress === undefined) break;
    progress_callback({ status: 'progress_total', progress });
  }
  return {
    model: {
      generation_config: { suppress_tokens: [], lang_to_id: {} },
      /** @param {{ inputs: Float32Array }} options */
      generate: async ({ inputs }) => {
        const volume = Math.sqrt(inputs.reduce((sum, sample) => sum + sample * sample, 0) / inputs.length);
        const { text } = await ask(`words?${new URLSearchParams({ seconds: String(inputs.length / 16_000), volume: String(volume) })}`);
        return { tolist: () => [[text]] };
      },
    },
    /** @param {Float32Array} samples */
    processor: async samples => ({ input_features: samples }),
    /** @param {string[]} text */
    tokenizer: { decode: ([text]) => text },
  };
}
