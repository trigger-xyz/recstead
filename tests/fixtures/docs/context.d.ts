// Names that a documentation fragment may use without declaring them: the public API, already imported,
// and the parts of an application that the text around the fragment describes. A block that imports
// Recstead itself does not see this file.
import type * as Core from 'recstead';
import type * as Hooks from 'recstead/react';

declare global {
  const createRecorder: typeof Core.createRecorder;
  const getCapabilities: typeof Core.getCapabilities;
  const isRecorderFailure: typeof Core.isRecorderFailure;
  const useRecorder: typeof Hooks.useRecorder;
  const useRecorderSession: typeof Hooks.useRecorderSession;
  const useRecordingUrl: typeof Hooks.useRecordingUrl;

  const recorder: Core.Recorder;
  const existingController: Core.Recorder;
  const options: Core.RecorderOptions;
  const onEvent: (event: Core.RecorderEvent) => void;
  const result: Core.RecordingResult;

  const recordButton: HTMLButtonElement;
  const outbox: { enqueue(recording: Blob, mimeType: string): void };
  const database: IDBDatabase;
  const id: string;
  const title: string;
  const note: { bytes: ArrayBuffer; mimeType: string };
  function renderRecordingState(snapshot: Core.RecorderSnapshot): void;
  function showReview(result: Core.RecordingResult): void;
  function showError(message: string): void;
  function offerDownload(recording: Blob): void;
}
