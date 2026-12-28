// The parts of other packages that registry/ uses. This keeps the package checks small: Transformers.js alone has 500 MB.
// `npm run check:registry` builds the same files against the real packages.
declare module '@huggingface/transformers' {
  export const env: {
    remoteHost: string; remotePathTemplate: string; cacheKey: string;
    backends: { onnx: { wasm?: { wasmPaths?: string | { mjs?: string | URL; wasm?: string | URL } } } };
  };
  export class Tensor {
    get data(): Float32Array | BigInt64Array | Uint8Array;
    tolist(): any[];
  }
  export class LogitsProcessor {
    _call(written: bigint[][], logits: Tensor): void;
  }
  export class LogitsProcessorList {
    push(processor: LogitsProcessor): void;
  }
  export interface AutomaticSpeechRecognitionPipeline {
    model: { generation_config: object | null; generate(options: { inputs: Tensor; logits_processor: LogitsProcessorList; [option: string]: unknown }): Promise<object | Tensor> };
    processor: (samples: Float32Array) => Promise<{ input_features: Tensor }>;
    tokenizer: { decode(tokens: number[], options: { skip_special_tokens: boolean }): string };
  }
  export function pipeline(task: 'automatic-speech-recognition', model: string, options: {
    device: Record<string, 'wasm' | 'webgpu'>; dtype: Record<string, 'q8' | 'fp16'>;
    progress_callback: (event: { status: 'progress_total'; progress: number } | { status: 'initiate' | 'download' | 'progress' | 'done'; file: string } | { status: 'ready' }) => void;
  }): Promise<AutomaticSpeechRecognitionPipeline>;
}
declare module '@fix-webm-duration/fix' {
  export function fixWebmDuration(blob: Blob, duration: number, options?: { logger?: ((message: string) => void) | false }): Promise<Blob>;
}
declare module 'ai' {
  export function transcribe(options: { model: string | { readonly modelId: string }; audio: Uint8Array | ArrayBuffer; abortSignal?: AbortSignal }): Promise<{ text: string }>;
}
declare module '@assistant-ui/react' {
  import type { JSX, ReactNode } from 'react';
  export type DictationAdapter = { listen: () => DictationAdapter.Session };
  export namespace DictationAdapter {
    type Status = { type: 'starting' | 'running' } | { type: 'ended'; reason: 'stopped' | 'cancelled' | 'error'; error?: unknown };
    type Result = { transcript: string; isFinal?: boolean };
    type Listen<Value> = (callback: (value: Value) => void) => () => void;
    type Session = { status: Status; stop: () => Promise<void>; cancel: () => void; onSpeechStart: Listen<void>; onSpeechEnd: Listen<Result>; onSpeech: Listen<Result> };
  }
  export interface ThreadListRuntime {
    getState(): { readonly mainThreadId: string; readonly threadItems: Readonly<Record<string, object>> };
    subscribe(callback: () => void): () => void;
  }
  export interface AssistantRuntime { readonly thread: object; readonly threads: ThreadListRuntime }
  export function AssistantRuntimeProvider(props: { runtime: AssistantRuntime; children: ReactNode }): JSX.Element;
  export function useAui(): { composer: { getState(): { text: string }; setText(text: string): void }; threads: { getState(): { mainThreadId: string } } };
  export function useAuiState<Value>(select: (state: { threadListItem: { readonly id: string }; composer: { lastDictationEnd?: { reason: 'stopped' | 'cancelled' | 'error'; error?: { code: string; message: string } } | undefined } }) => Value): Value;
}
