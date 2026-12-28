// What the files on the page about testing find in Jest or Vitest, and the part of Testing Library that they use.
// `npm run check:consumers` runs them with the real packages.
declare module '@testing-library/react' {
  import type { JSX } from 'react';
  export function render(ui: JSX.Element): { unmount(): void };
  export const fireEvent: { click(element: HTMLElement): boolean };
  export const screen: {
    getByRole(role: string, options?: { name?: string }): HTMLElement;
    findByRole(role: string, options?: { name?: string }): Promise<HTMLElement>;
  };
}
declare module 'vitest/config' {
  export function defineConfig(config: { test: { dir: string; environment: string; globals: boolean } }): object;
}
declare function beforeEach(prepare: () => void): void;
declare function test(name: string, run: () => Promise<void>): void;
declare function expect(value: unknown): { toBe(wanted: unknown): void; not: { toBeNull(): void } };
