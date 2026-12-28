/** Compare MIME essences and explicit codec sets without inventing absent evidence. */
function parse(value: string): { essence: string; codecs: string[] | null } {
  const parts = value.split(';');
  const essence = (parts.shift() ?? '').trim().toLowerCase();
  let codecs: string[] | null = null;
  for (const parameter of parts) {
    const match = /^\s*codecs\s*=\s*(.*?)\s*$/i.exec(parameter);
    if (match) {
      let content = match[1] ?? '';
      if (content.startsWith('"') && content.endsWith('"')) content = content.slice(1, -1);
      codecs = [...new Set(content.split(',').map(codec => codec.trim()).filter(Boolean))].sort();
    }
  }
  return { essence, codecs };
}

export function compatibleMime(a: string, b: string): boolean {
  if (!a || !b) return true;
  const left = parse(a);
  const right = parse(b);
  return left.essence === right.essence && (left.codecs === null || right.codecs === null ||
    (left.codecs.length === right.codecs.length && left.codecs.every((codec, index) => codec === right.codecs?.[index])));
}

export function informativeMime(previous: string, incoming: string): string {
  if (!previous) return incoming;
  return parse(previous).codecs === null && parse(incoming).codecs !== null ? incoming : previous;
}

/** The usual file extension. Browsers record the first three formats, replacements for MediaRecorder the others. */
export function extensionFor(value: string): string {
  switch (parse(value).essence.replace(/^(?:audio|video)\/(?:x-)?/, '')) {
    case 'webm': return 'webm';
    case 'ogg': return 'ogg';
    case 'mp4': case 'm4a': return 'm4a';
    case 'mpeg': case 'mp3': return 'mp3';
    case 'wav': case 'wave': return 'wav';
    case 'aac': return 'aac';
    case 'flac': return 'flac';
    default: return 'bin';
  }
}

/**
 * The audio as a file named after its format. `window.File` is not always the browser's own:
 * cordova-plugin-file replaces it with an object that holds no data. A form still makes a real one.
 */
export function toFile(parts: BlobPart[], type: string, name = `recording.${extensionFor(type)}`): File {
  const blob = new Blob(parts, { type });
  for (const make of [
    () => new File([blob], name, { type }),
    () => { const form = new FormData(); form.append('audio', blob, name); return form.get('audio'); },
  ]) {
    try {
      const file: unknown = make();
      if (file instanceof Blob && file.size === blob.size && (file as File).name === name) return file as File;
    } catch { /* The next one may work. */ }
  }
  throw new Error('There is no File here, and no FormData that makes one, or a script has replaced both.');
}

export function isWebm(value: string): boolean {
  return /^(?:audio|video)\/webm$/.test(parse(value).essence);
}
