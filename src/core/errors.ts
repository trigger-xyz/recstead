import { createFailure, nativeName, NOT_READY_MESSAGE } from './failure.js';
import type { RecorderErrorCode, RecorderFailure } from './types.js';

export { nativeName };

const messages: Record<RecorderErrorCode, string> = {
  UNSUPPORTED_ENVIRONMENT: 'This environment does not provide browser microphone recording.',
  INSECURE_CONTEXT: 'Microphone recording requires a secure context.',
  PERMISSION_DENIED: 'Microphone access was denied or blocked by browser policy.',
  DEVICE_NOT_FOUND: 'No matching microphone was found.',
  DEVICE_UNAVAILABLE: 'The microphone could not be opened.',
  CONSTRAINTS_UNSATISFIED: 'The microphone constraints could not be satisfied.',
  UNSUPPORTED_FORMAT: 'The requested recording format is unavailable.',
  INVALID_SOURCE: 'Recording requires exactly one live audio track and no other tracks.',
  SOURCE_ENDED: 'The microphone track ended before recording finished.',
  RECORDING_FAILED: 'The browser could not complete recording.',
  INITIALIZATION_TIMEOUT: 'The browser did not acknowledge recording startup.',
  FINALIZATION_TIMEOUT: 'The browser did not finish recording before the finalization deadline.',
  BUFFER_LIMIT: 'The recording exceeded its retained byte limit.',
  EMPTY_OUTPUT: 'The browser finished recording without audio data.',
  MIME_MISMATCH: 'The browser returned incompatible recording formats in one session.',
  BUSY: 'The recorder is busy with another operation.',
  INVALID_STATE: 'This command is unavailable in the current recorder state.',
  INVALID_OPTIONS: 'Recorder options are invalid.',
  NOT_READY: NOT_READY_MESSAGE,
  CANCELLED: 'The recording operation was cancelled.',
  ACQUISITION_PENDING: 'Resolve the outstanding browser permission request before recording again.',
  DISPOSED: 'This recorder has been disposed.',
};

const phases: Record<RecorderFailure['phase'], true> = {
  capability: true, acquire: true, initialize: true, record: true, finalize: true, command: true,
};

export function failure(
  code: RecorderErrorCode,
  phase?: RecorderFailure['phase'],
  details?: Parameters<typeof createFailure>[3],
): RecorderFailure {
  return createFailure(messages[code], code, phase, details);
}

/** Structural, so a failure from another copy or bundle of this package is recognized too. */
export function isRecorderFailure(value: unknown): value is RecorderFailure {
  if (typeof value !== 'object' || value === null) return false;
  try {
    const candidate = value as Partial<RecorderFailure>;
    return candidate.name === 'RecorderFailure' && typeof candidate.code === 'string' &&
      Object.prototype.hasOwnProperty.call(messages, candidate.code) && typeof candidate.message === 'string' &&
      typeof candidate.phase === 'string' && Object.prototype.hasOwnProperty.call(phases, candidate.phase) &&
      (candidate.partial === undefined || candidate.partial.completion === 'partial');
  } catch { return false; }
}

export function acquireFailure(cause: unknown, sessionId: string): RecorderFailure {
  const codes: Record<string, RecorderErrorCode> = {
    NotAllowedError: 'PERMISSION_DENIED', SecurityError: 'PERMISSION_DENIED',
    NotFoundError: 'DEVICE_NOT_FOUND', NotReadableError: 'DEVICE_UNAVAILABLE',
    AbortError: 'DEVICE_UNAVAILABLE', OverconstrainedError: 'CONSTRAINTS_UNSATISFIED',
  };
  const name = nativeName(cause) ?? '';
  const code = Object.prototype.hasOwnProperty.call(codes, name) ? codes[name] : 'RECORDING_FAILED';
  return failure(code, 'acquire', { sessionId, cause });
}
