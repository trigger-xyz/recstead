// Names that a documentation fragment may use without declaring them: the public API, already imported,
// and the parts of an application that the text around the fragment describes. A block that imports
// Recstead itself does not see this file.
import type * as Core from 'recstead';
import type * as Hooks from 'recstead/react';
import type { Dispatch, JSX, ReactNode, SetStateAction } from 'react';

declare global {
  const createRecorder: typeof Core.createRecorder;
  const getCapabilities: typeof Core.getCapabilities;
  const isRecorderFailure: typeof Core.isRecorderFailure;
  const useRecorder: typeof Hooks.useRecorder;
  const useRecorderSession: typeof Hooks.useRecorderSession;
  const useRecordingTime: typeof Hooks.useRecordingTime;
  const useRecordingUrl: typeof Hooks.useRecordingUrl;

  const recorder: Core.Recorder;
  const existingController: Core.Recorder;
  const VoiceInput: typeof import('@/components/voice-input').VoiceInput;
  const VoiceRecorder: typeof import('@/components/voice-recorder').VoiceRecorder;
  const { useSilence, watchSilence }: typeof import('@/hooks/use-silence');
  const { transcribeInBrowser }: typeof import('@/lib/transcribe-in-browser');
  const file: File;
  // The settings of Transformers.js, inside the worker.
  const env: typeof import('@huggingface/transformers').env;
  const runtime: import('@assistant-ui/react').AssistantRuntime;
  const { createDictationAdapter }: typeof import('@/lib/dictation-adapter');
  const options: Core.RecorderOptions;
  const onEvent: (event: Core.RecorderEvent) => void;
  const result: Core.RecordingResult;

  const recordButton: HTMLButtonElement;
  const outbox: { enqueue(recording: Blob, mimeType: string): void };
  const database: IDBDatabase;
  const id: string;
  const title: string;
  const note: { bytes: ArrayBuffer; mimeType: string };
  // The pages about the browser's own recorder.
  const stream: MediaStream;
  const chunks: Blob[];
  const player: HTMLAudioElement;
  const mimeType: string;
  const form: FormData;
  const useEffect: typeof import('react').useEffect;
  const useRef: typeof import('react').useRef;
  const useState: typeof import('react').useState;
  function showProblem(error: unknown): void;
  function canRecord(): boolean;
  // Other libraries, on the pages for people who use them.
  function useReactMediaRecorder(options: { audio: true; blobPropertyBag?: BlobPropertyBag; mediaRecorderOptions?: MediaRecorderOptions }): { stopRecording: () => void };
  function AudioVisualizer(props: { blob: Blob; width: number; height: number; currentTime: number }): JSX.Element;
  // A server route reads its configuration from here.
  const process: { env: Record<string, string | undefined> };

  function renderRecordingState(snapshot: Core.RecorderSnapshot): void;
  function showReview(result: Core.RecordingResult): void;
  function showError(message: string): void;
  function offerDownload(recording: Blob): void;
  function insert(text: string): void;
  // The chat box of shadcn's chatbot template.
  const input: string;
  const setInput: Dispatch<SetStateAction<string>>;
  const models: { id: string }[];
  const model: string;
  function onModelChange(model: string): void;
  const isBusy: boolean;
  function onStop(): void;
  function ModelSelect(props: { models: typeof models; value: string; onValueChange: typeof onModelChange }): JSX.Element;
  const { InputGroupAddon, InputGroupButton }: typeof import('@/components/ui/input-group');
  const { ArrowUpIcon, SquareIcon }: typeof import('lucide-react');
  // A chat box made with the older AI Elements.
  function usePromptInputController(): { textInput: { value: string; setInput: (value: string) => void } };
  function PromptInputFooter(props: { children: ReactNode }): JSX.Element;
  function PromptInputSubmit(): JSX.Element;
}
