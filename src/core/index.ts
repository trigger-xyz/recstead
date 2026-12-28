export { createRecorder } from './controller.js';
export { getCapabilities } from './platform.js';
export { isRecorderFailure } from './errors.js';
// One by one, because TypeScript 4 cannot read `export type *` in the declarations.
export type {
  Capabilities, CompleteRecording, PartialRecording, Recorder, RecorderErrorCode, RecorderEvent, RecorderFailure, RecorderOptions,
  RecorderSnapshot, RecorderSource, RecorderStatus, RecordingResult, RecordingWarning, SessionInfo, StopReason, WarningCode,
} from './types.js';
