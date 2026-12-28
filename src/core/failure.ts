import type { PartialRecording, RecorderErrorCode, RecorderFailure } from './types.js';

// Separate from the message table, so the React entry can build the one failure it raises
// without bundling the rest of the core.
export const NOT_READY_MESSAGE = 'The recorder is not mounted.';

export function createFailure(
  message: string,
  code: RecorderErrorCode,
  phase: RecorderFailure['phase'] = 'command',
  details: { sessionId?: string; cause?: unknown; partial?: PartialRecording } = {},
): RecorderFailure {
  const error = new Error(message) as RecorderFailure;
  Object.defineProperties(error, {
    name: { value: 'RecorderFailure', enumerable: true },
    code: { value: code, enumerable: true },
    phase: { value: phase, enumerable: true },
  });
  if (details.sessionId !== undefined) Object.defineProperty(error, 'sessionId', { value: details.sessionId, enumerable: true });
  if ('cause' in details) {
    Object.defineProperty(error, 'cause', { value: details.cause });
    const name = nativeName(details.cause);
    if (name) Object.defineProperty(error, 'nativeName', { value: name, enumerable: true });
  }
  if (details.partial) Object.defineProperty(error, 'partial', { value: details.partial, enumerable: true });
  return Object.freeze(error);
}

export function nativeName(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined;
  try {
    const name = (cause as { name?: unknown }).name;
    return typeof name === 'string' ? name : undefined;
  } catch { return undefined; }
}
