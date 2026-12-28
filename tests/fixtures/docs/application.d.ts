// The parts of other packages that the documentation and the components in registry/ use. This keeps the
// package checks small. `npm run check:registry` builds the same code against the real packages.
declare module '@/components/ui/button' {
  import type { ComponentProps, JSX } from 'react';
  export function Button(props: ComponentProps<'button'> & {
    variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link';
    size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg';
  }): JSX.Element;
}
declare module '@/lib/utils' {
  export function cn(...classes: (string | false | null | undefined)[]): string;
}
declare module '@ai-sdk/react' {
  export function useChat(): {
    messages: { id: string; parts: ({ type: 'text'; text: string } | { type: 'file'; url: string })[] }[];
    sendMessage(message: { text: string }): Promise<void>;
  };
}
declare module '@ai-sdk/openai' {
  export const openai: { transcription(model: string): { readonly modelId: string } };
}
declare module 'ai' {
  export function transcribe(options: { model: { readonly modelId: string }; audio: Uint8Array; abortSignal?: AbortSignal }): Promise<{ text: string }>;
}
declare module 'node:fs' {
  export function openAsBlob(path: string): Promise<Blob>;
}
declare module 'node:fs/promises' {
  export function writeFile(path: string, data: ReadableStream<Uint8Array>): Promise<void>;
}
