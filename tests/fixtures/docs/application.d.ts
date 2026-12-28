// The parts of other packages that the documentation and the components in registry/ use. This keeps the
// package checks small. `npm run check:registry` builds the same code against the real packages.
declare module '@/components/ui/button' {
  import type { ComponentProps, JSX } from 'react';
  export function Button(props: ComponentProps<'button'> & {
    variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link';
    size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg';
  }): JSX.Element;
}
declare module '@/components/ui/input-group' {
  import type { ComponentProps, JSX } from 'react';
  export function InputGroup(props: ComponentProps<'div'>): JSX.Element;
  export function InputGroupAddon(props: ComponentProps<'div'> & { align?: 'inline-start' | 'inline-end' | 'block-start' | 'block-end' }): JSX.Element;
  export function InputGroupButton(props: ComponentProps<'button'> & { variant?: 'default' | 'outline' | 'ghost'; size?: 'xs' | 'sm' | 'icon-xs' | 'icon-sm' }): JSX.Element;
  export function InputGroupTextarea(props: ComponentProps<'textarea'>): JSX.Element;
}
declare module 'lucide-react' {
  import type { JSX } from 'react';
  export function ArrowUpIcon(): JSX.Element;
  export function SquareIcon(): JSX.Element;
}
declare module '@/lib/utils' {
  export function cn(...classes: (string | false | null | undefined)[]): string;
}
// The reader's own component, which records with another library.
declare module '@/components/recorder' {
  import type { JSX } from 'react';
  export default function Recorder(): JSX.Element;
}
declare module 'vue' {
  interface ShallowRef<Value> { value: Value }
  export function shallowRef<Value>(value: Value): ShallowRef<Value>;
  export function shallowRef<Value>(): ShallowRef<Value | undefined>;
  export function watch<Value>(source: () => Value, react: (value: Value, before: Value | undefined, onCleanup: (clean: () => void) => void) => void): () => void;
  export function onScopeDispose(clean: () => void): void;
  export function onDeactivated(hook: () => void): void;
  export function getCurrentInstance(): object | null;
}
declare module 'next/dynamic' {
  import type { ComponentType } from 'react';
  export default function dynamic<Props>(load: () => Promise<{ default: ComponentType<Props> }>, options: { ssr: false }): ComponentType<Props>;
}
declare module '@ai-sdk/react' {
  export function useChat(): {
    messages: { id: string; parts: ({ type: 'text'; text: string } | { type: 'file'; url: string })[] }[];
    sendMessage(message: { text: string }): Promise<void>;
  };
}
declare module '@assistant-ui/ai-sdk' {
  import type { AssistantRuntime, DictationAdapter } from '@assistant-ui/react';
  export function useChatRuntime(options: { adapters: { dictation: DictationAdapter } }): AssistantRuntime;
}
declare module '@/components/assistant-ui/elements/thread.aui' {
  import type { JSX } from 'react';
  export function Thread(): JSX.Element;
}
declare module '@ai-sdk/openai' {
  export const openai: { transcription(model: string): { readonly modelId: string } };
}
declare module '@ricky0123/vad-web' {
  export class MicVAD {
    static new(options: { getStream: () => Promise<MediaStream>; onSpeechEnd: (audio: Float32Array) => void; redemptionMs: number; minSpeechMs: number;
      baseAssetPath: string; onnxWASMBasePath: string }): Promise<MicVAD>;
    start(): Promise<void>;
    destroy(): Promise<void>;
  }
}
declare module '@playwright/test' {
  export const chromium: { launch(options: { args: string[] }): Promise<unknown> };
}
declare module 'node:fs' {
  export function openAsBlob(path: string): Promise<Blob>;
}
declare module 'node:fs/promises' {
  export function writeFile(path: string, data: ReadableStream<Uint8Array>, options?: { flag?: string; mode?: number }): Promise<void>;
  export function stat(path: string): Promise<{ mode: number }>;
}
