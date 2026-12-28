export type RecorderStatus =
  | 'idle' | 'acquiring' | 'initializing' | 'recording' | 'paused'
  | 'stopping' | 'finalizing' | 'ready' | 'failed' | 'disposed';

export type RecorderSource = { kind: 'microphone'; constraints?: MediaTrackConstraints | undefined };

/**
 * An explicit `undefined` keeps the default, so every option also accepts it.
 * That keeps `{ maxBytes: maybeLimit }` valid under `exactOptionalPropertyTypes`.
 */
export interface RecorderOptions {
  source?: RecorderSource | undefined;
  mime?: { candidates: readonly string[]; fallback: 'browser' | 'error' } | undefined;
  audioBitsPerSecond?: number | undefined;
  maxBytes?: number | undefined;
  maxActiveMs?: number | undefined;
  initializationTimeoutMs?: number | undefined;
  finalizationTimeoutMs?: number | undefined;
}

export interface SessionInfo {
  readonly sessionId: string;
  readonly startedAt: number;
  readonly requestedMimeType: string | null;
  readonly recorderMimeType: string;
}
/** Why a recording ended. Each reason belongs to one kind of result: a complete one or a partial one. */
export type StopReason = CompleteRecording['reason'] | PartialRecording['reason'];
export type WarningCode = 'track-muted' | 'track-unmuted' | 'track-disabled' |
  'page-hidden' | 'mime-unknown' | 'mime-disagreement';
export interface RecordingWarning {
  readonly code: WarningCode;
  readonly atActiveMs: number;
}
export interface RecordingResult {
  readonly sessionId: string;
  /** The audio. Its name fits its format, such as `recording.webm`, and a form upload sends that name. */
  readonly blob: File;
  readonly bytes: number;
  readonly receivedBytes: number;
  readonly mimeType: string;
  /** The usual file extension for `mimeType`: `webm`, `ogg` or `m4a` in browsers, and `bin` for an unknown format. */
  readonly extension: string;
  readonly mimeSource: 'chunk' | 'recorder' | 'unknown';
  readonly recorderMimeType: string;
  readonly completion: 'complete' | 'partial';
  readonly reason: StopReason;
  readonly activeMs: number;
  readonly wallMs: number;
  readonly warnings: readonly RecordingWarning[];
}
/** All of the audio. Only this comes from `stop()`, a `result` event and a snapshot that is `ready`. */
export interface CompleteRecording extends RecordingResult {
  readonly completion: 'complete';
  readonly reason: 'user' | 'duration-limit' | 'recorder-stopped';
}
/** What was kept of a recording that failed. */
export interface PartialRecording extends RecordingResult {
  readonly completion: 'partial';
  readonly reason: 'source-ended' | 'byte-limit' | 'recorder-error' | 'finalization-timeout';
}
export type RecorderErrorCode =
  | 'UNSUPPORTED_ENVIRONMENT' | 'INSECURE_CONTEXT' | 'PERMISSION_DENIED'
  | 'DEVICE_NOT_FOUND' | 'DEVICE_UNAVAILABLE' | 'CONSTRAINTS_UNSATISFIED'
  | 'UNSUPPORTED_FORMAT' | 'INVALID_SOURCE' | 'SOURCE_ENDED'
  | 'RECORDING_FAILED' | 'INITIALIZATION_TIMEOUT' | 'FINALIZATION_TIMEOUT'
  | 'BUFFER_LIMIT' | 'EMPTY_OUTPUT' | 'MIME_MISMATCH'
  | 'BUSY' | 'INVALID_STATE' | 'INVALID_OPTIONS' | 'NOT_READY'
  | 'CANCELLED' | 'ACQUISITION_PENDING' | 'DISPOSED';
export interface RecorderFailure extends Error {
  readonly name: 'RecorderFailure';
  readonly code: RecorderErrorCode;
  readonly phase: 'capability' | 'acquire' | 'initialize' | 'record' | 'finalize' | 'command';
  readonly sessionId?: string;
  readonly nativeName?: string;
  readonly cause?: unknown;
  readonly partial?: PartialRecording;
}
/** Check the `status`, and TypeScript knows whether there is a result or an error. */
export type RecorderSnapshot = {
  readonly sessionId: string | null;
  readonly permissionPending: boolean;
  readonly trackMuted: boolean;
  readonly timing: {
    readonly activeMs: number;
    readonly activeSince: number | null;
    readonly startedAt: number | null;
  };
} & (
  | { readonly status: 'ready'; readonly result: CompleteRecording; readonly error: null }
  /** The result is what was kept of a recording that broke off, if there is anything. */
  | { readonly status: 'failed'; readonly result: PartialRecording | null; readonly error: RecorderFailure }
  | { readonly status: Exclude<RecorderStatus, 'ready' | 'failed'>; readonly result: null; readonly error: null }
);
export type RecorderEvent =
  | { readonly type: 'state'; readonly snapshot: RecorderSnapshot }
  | { readonly type: 'result'; readonly result: CompleteRecording }
  | { readonly type: 'error'; readonly error: RecorderFailure }
  | { readonly type: 'warning'; readonly warning: RecordingWarning };
export interface Recorder {
  start(options?: RecorderOptions): Promise<SessionInfo>;
  stop(): Promise<CompleteRecording | null>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  cancel(): Promise<void>;
  reset(): Promise<void>;
  dispose(): Promise<void>;
  getSnapshot(): RecorderSnapshot;
  /**
   * The live microphone, for a level meter, a waveform or speech detection. `null` unless the
   * status is `recording` or `paused`. It never asks for permission.
   *
   * The stream holds a copy of the recorded track. Nothing you do to it changes the recording, and
   * Recstead stops the copy when the recording ends. Later calls return the same stream, or a new
   * one if you stopped its track or changed what it holds. While the recording is paused it still
   * carries sound. Clones you make of the copy are yours to stop: one that you forget keeps the
   * microphone on.
   */
  getAnalysisStream(): MediaStream | null;
  subscribe(listener: () => void): () => void;
  onEvent(listener: (event: RecorderEvent) => void): () => void;
}
export interface Capabilities {
  readonly environment: 'browser' | 'server';
  readonly secureContext: boolean | null;
  readonly mediaRecorder: boolean;
  readonly microphone: boolean;
  /** One entry for each type passed to `getCapabilities()`; any other type reads `undefined`. */
  readonly mimeSupport: Readonly<Record<string, boolean | null | undefined>>;
}
