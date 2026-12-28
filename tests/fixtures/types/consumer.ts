// Type-only consumer: compiled against the installed package by each TypeScript version.
import {
  createRecorder, getCapabilities, isRecorderFailure,
  type Capabilities, type CompleteRecording, type PartialRecording, type Recorder, type RecorderErrorCode, type RecorderEvent, type RecorderFailure,
  type RecorderOptions, type RecorderSnapshot, type RecorderSource, type RecorderStatus, type RecordingResult,
  type RecordingWarning, type SessionInfo, type StopReason, type WarningCode,
} from 'recstead';
import { createRecorder as createFromCore, getCapabilities as capabilitiesFromCore, isRecorderFailure as isFailureFromCore } from 'recstead/core';
import {
  useRecorder, useRecorderSession, useRecordingTime, useRecordingUrl, type RecorderCallbacks, type RecorderView,
} from 'recstead/react';
import { fixWebmDuration } from 'recstead/webm';
import { toSamples, toWav } from 'recstead/wav';

const options: RecorderOptions = {
  source: { kind: 'microphone', constraints: { echoCancellation: true } },
  mime: { candidates: ['audio/webm;codecs=opus', 'audio/mp4'], fallback: 'browser' },
  maxBytes: 1024, maxActiveMs: 1000, initializationTimeoutMs: 1000, finalizationTimeoutMs: 1000,
};
// The reference promises that an explicit undefined keeps the default. The fixture is compiled with
// exactOptionalPropertyTypes, where that only type-checks if the declarations say so.
const maybe = (value: number): number | undefined => (value > 0 ? value : undefined);
const defaulted: RecorderOptions = {
  source: undefined, mime: undefined, audioBitsPerSecond: maybe(0), maxBytes: maybe(0), maxActiveMs: maybe(0),
  initializationTimeoutMs: maybe(0), finalizationTimeoutMs: maybe(0),
};
const unconstrained: RecorderOptions = { source: { kind: 'microphone', constraints: undefined } };
const silent: RecorderCallbacks = { onEvent: undefined };
const recorder: Recorder = createRecorder(options);
const same: typeof createRecorder = createFromCore;
const capabilities: Capabilities = getCapabilities(['audio/webm']);
const supported: boolean | null | undefined = capabilities.mimeSupport['audio/webm'];

export async function record(): Promise<Blob | null> {
  const info: SessionInfo = await recorder.start({ maxBytes: 2048 });
  const snapshot: RecorderSnapshot = recorder.getSnapshot();
  const status: RecorderStatus = snapshot.status;
  try {
    const result: RecordingResult | null = await recorder.stop();
    return result && result.completion === 'complete' && status !== 'failed' && info.sessionId === result.sessionId ? result.blob : null;
  } catch (error) {
    if (!isRecorderFailure(error)) throw error;
    const failure: RecorderFailure = error;
    const code: RecorderErrorCode = failure.code;
    return code === 'BUFFER_LIMIT' ? failure.partial?.blob ?? null : null;
  }
}

export function describe(event: RecorderEvent): string {
  // The event union must narrow by its discriminant.
  switch (event.type) {
    case 'state': return event.snapshot.status;
    case 'result': return event.result.mimeType;
    case 'error': return event.error.code;
    case 'warning': return event.warning.code;
  }
}

// Each status says what else there is, in a snapshot and in what the hooks return.
export function outcome(snapshot: RecorderSnapshot, view: RecorderView): [Blob, string, string | undefined] | null {
  if (snapshot.status === 'ready' && view.status === 'failed') return [snapshot.result.blob, view.error.code, view.result?.mimeType];
  if (snapshot.status === 'recording') { const nothing: null = snapshot.result; return nothing; }
  // @ts-expect-error A failed recording may have left nothing.
  if (snapshot.status === 'failed') void snapshot.result.blob;
  // @ts-expect-error A finished recording has its result.
  const impossible: RecorderSnapshot = { ...snapshot, status: 'ready', result: null, error: null };
  void impossible;
  return null;
}

// Every way to a finished recording gives a complete one, so a function that sends it can insist on that.
export async function onlyComplete(send: (recording: CompleteRecording) => void, keep: (recording: PartialRecording) => void): Promise<void> {
  const either: ((recording: RecordingResult) => void)[] = [];
  recorder.onEvent(event => {
    if (event.type === 'result') send(event.result);
    if (event.type === 'error' && event.error.partial) keep(event.error.partial);
  });
  const snapshot = recorder.getSnapshot();
  if (snapshot.status === 'ready') send(snapshot.result);
  if (snapshot.status === 'failed' && snapshot.result) {
    keep(snapshot.result);
    // @ts-expect-error A part must not pass for the whole.
    send(snapshot.result);
  }
  // The reason says the same: each belongs to one of the two.
  if (snapshot.result?.reason === 'user') send(snapshot.result);
  if (snapshot.result?.reason === 'source-ended') keep(snapshot.result);
  const result = await recorder.stop();
  if (result) {
    send(result);
    for (const take of either) take(result);
    // @ts-expect-error All of the audio cannot come from a microphone that has gone.
    const contradiction: CompleteRecording = { ...result, reason: 'source-ended' };
    void contradiction;
  }
}

export function useEverything(shared: Recorder): (string | null)[] {
  const callbacks: RecorderCallbacks = { onEvent: event => { void describe(event); } };
  const owned: RecorderView = useRecorder(options, callbacks);
  const observed: RecorderView = useRecorderSession(shared, callbacks);
  const start: (overrides?: RecorderOptions) => Promise<SessionInfo> = owned.start;
  void start;
  const live: (MediaStream | null)[] = [shared.getAnalysisStream(), owned.getAnalysisStream(), observed.getAnalysisStream()];
  const elapsed: number = useRecordingTime(owned) + useRecordingTime(shared.getSnapshot(), 1000);
  void [live, elapsed];
  return [useRecordingUrl(owned.result), useRecordingUrl(observed.result)];
}

// Exact unions: the build fails if a member is added, removed or renamed without this file changing too.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const exactly = <_Check extends true>(): void => undefined;
exactly<Same<RecorderStatus, 'idle' | 'acquiring' | 'initializing' | 'recording' | 'paused' | 'stopping' | 'finalizing' | 'ready' | 'failed' | 'disposed'>>();
exactly<Same<RecorderErrorCode, 'UNSUPPORTED_ENVIRONMENT' | 'INSECURE_CONTEXT' | 'PERMISSION_DENIED' | 'DEVICE_NOT_FOUND' | 'DEVICE_UNAVAILABLE' |
  'CONSTRAINTS_UNSATISFIED' | 'UNSUPPORTED_FORMAT' | 'INVALID_SOURCE' | 'SOURCE_ENDED' | 'RECORDING_FAILED' | 'INITIALIZATION_TIMEOUT' |
  'FINALIZATION_TIMEOUT' | 'BUFFER_LIMIT' | 'EMPTY_OUTPUT' | 'MIME_MISMATCH' | 'BUSY' | 'INVALID_STATE' | 'INVALID_OPTIONS' | 'NOT_READY' | 'CANCELLED' |
  'ACQUISITION_PENDING' | 'DISPOSED'>>();
exactly<Same<StopReason, 'user' | 'duration-limit' | 'source-ended' | 'byte-limit' | 'recorder-stopped' | 'recorder-error' | 'finalization-timeout'>>();
exactly<Same<RecordingResult['reason'], StopReason>>();
exactly<Same<CompleteRecording['reason'], 'user' | 'duration-limit' | 'recorder-stopped'>>();
exactly<Same<PartialRecording['reason'], 'source-ended' | 'byte-limit' | 'recorder-error' | 'finalization-timeout'>>();
exactly<Same<WarningCode, 'track-muted' | 'track-unmuted' | 'track-disabled' | 'page-hidden' | 'mime-unknown' | 'mime-disagreement'>>();
exactly<Same<RecordingResult['completion'], 'complete' | 'partial'>>();
exactly<Same<RecordingResult['mimeSource'], 'chunk' | 'recorder' | 'unknown'>>();
exactly<Same<RecorderFailure['phase'], 'capability' | 'acquire' | 'initialize' | 'record' | 'finalize' | 'command'>>();
exactly<Same<Capabilities['environment'], 'browser' | 'server'>>();
exactly<Same<Capabilities['mimeSupport'][string], boolean | null | undefined>>();
exactly<Same<RecorderSource['kind'], 'microphone'>>();
exactly<Same<keyof RecorderOptions, 'source' | 'mime' | 'audioBitsPerSecond' | 'maxBytes' | 'maxActiveMs' | 'initializationTimeoutMs' | 'finalizationTimeoutMs'>>();
exactly<Same<keyof Recorder, 'start' | 'stop' | 'pause' | 'resume' | 'cancel' | 'reset' | 'dispose' | 'getSnapshot' | 'getAnalysisStream' | 'subscribe' | 'onEvent'>>();

export function inspect(result: RecordingResult, snapshot: RecorderSnapshot): number {
  // Required fields are present without a check, and results and snapshots are read-only.
  const warning: RecordingWarning | undefined = result.warnings[0];
  const total: number = result.bytes + result.receivedBytes + result.activeMs + result.wallMs + (warning?.atActiveMs ?? 0) + snapshot.timing.activeMs;
  const named: [File, string, string] = [result.blob, result.blob.name, result.extension];
  void named;
  // @ts-expect-error A result cannot be modified.
  result.bytes = 0;
  // @ts-expect-error Its warnings cannot be modified.
  result.warnings.push({ code: 'page-hidden', atActiveMs: 0 });
  // @ts-expect-error A snapshot cannot be modified.
  snapshot.status = 'idle';
  // @ts-expect-error Nor can its timing.
  snapshot.timing.activeMs = 0;
  return total;
}

// A named file stays one, and samples can move to a worker without a copy.
export async function convert(file: File, blob: Blob, worker: Worker): Promise<[File, Blob, File]> {
  const samples: Float32Array = await toSamples(blob, 16_000);
  const moved = await toSamples(blob, 16_000);
  worker.postMessage(moved, [moved.buffer]);
  void samples;
  return [await fixWebmDuration(file), await fixWebmDuration(blob, 5_000), await toWav(blob, 16_000)];
}
// Passed on without being called, where TypeScript goes by the last of several declarations.
const repaired = (loading: Promise<Blob>): Promise<Blob> => loading.then(fixWebmDuration);
const repair: (...parameters: Parameters<typeof fixWebmDuration>) => ReturnType<typeof fixWebmDuration> = fixWebmDuration;
const content = async (recording: Blob): Promise<string> => (await repair(recording, 5_000)).text();

// The explicit core entry has the same functions, callable with their optional arguments omitted.
const fromCore: [Recorder, Capabilities, boolean] = [createFromCore(), capabilitiesFromCore(), isFailureFromCore(null)];
const bitrate: RecorderOptions = { audioBitsPerSecond: 64_000 };

void [same, supported, defaulted, unconstrained, silent, fromCore, bitrate, repaired, content];
