import { constraintNames } from './platform.js';
import type { RecorderOptions } from './types.js';

export interface Options {
  constraints: MediaTrackConstraints | true;
  mime: RecorderOptions['mime'];
  audioBitsPerSecond: number | undefined;
  maxBytes: number;
  maxActiveMs: number;
  initializationTimeoutMs: number;
  finalizationTimeoutMs: number;
}

/** Thrown for a value that cannot be used. Whatever else is thrown while options are read comes from the application. */
export const invalidOption = new Error('An option cannot be used.');

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/** Any kind of list as an array of its own. */
const list = (value: unknown): unknown =>
  isObject(value) && Symbol.iterator in value ? [...value as Iterable<unknown>] : value;

/** A copy with what the browser would find. It asks for each name that it knows, so a value also counts on a prototype. */
const members = (value: object, names: readonly string[], copy: (member: unknown, name: string) => unknown): object =>
  Object.fromEntries([...new Set([...Object.keys(value), ...names])]
    .map(name => [name, copy((value as Record<string, unknown>)[name], name)] as const)
    .filter(([, member]) => member !== undefined));

/** What is asked of one property. The browser takes a list as one for some of them, and asks for its members for others. */
const limits = (value: unknown): unknown => {
  if (!isObject(value)) return value;
  const read = list(value);
  const named = members(value, ['exact', 'ideal', 'min', 'max'], list);
  return Array.isArray(read) ? Object.assign(read, named) : named;
};

/**
 * The constraints as they are now, because a page can have replaced getUserMedia() with a function that waits before it
 * passes them on.
 */
const constraintSet = (value: unknown, names: readonly string[]): unknown => !isObject(value) ? value :
  members(value, names, (member, name) => {
    const sets = name === 'advanced' ? list(member) : null;
    return Array.isArray(sets) ? sets.map(set => constraintSet(set, names)) : limits(member);
  });

export function resolveOptions(defaults: RecorderOptions, overrides: RecorderOptions = {}): Options {
  const read = <Name extends keyof RecorderOptions>(name: Name): RecorderOptions[Name] => {
    const value = overrides[name];
    return value === undefined ? defaults[name] : value;
  };
  const check = (valid: boolean): void => { if (!valid) throw invalidOption; };
  const integer = (value: number | undefined, fallback: number, least = 1, most = Number.MAX_SAFE_INTEGER): number => {
    const result = value === undefined ? fallback : value;
    check(Number.isSafeInteger(result) && result >= least && result <= most);
    return result;
  };
  // An option can be a getter, so each is read once.
  const source: unknown = read('source');
  let constraints: unknown;
  if (source !== undefined) {
    check(typeof source === 'object' && source !== null);
    const { kind, constraints: wanted } = source as { kind?: unknown; constraints?: unknown };
    check(kind === 'microphone');
    check(wanted === undefined || (typeof wanted === 'object' && wanted !== null && !Array.isArray(wanted)));
    constraints = wanted;
  }
  const audioBitsPerSecond = read('audioBitsPerSecond');
  const mime: unknown = read('mime');
  let format: RecorderOptions['mime'];
  if (mime !== undefined) {
    check(typeof mime === 'object' && mime !== null);
    const { candidates, fallback } = mime as { candidates?: unknown; fallback?: unknown };
    check(fallback === 'browser' || fallback === 'error');
    check(Array.isArray(candidates));
    const types = [...candidates as unknown[]];
    check(types.every(type => typeof type === 'string' && type.trim().length > 0));
    format = { candidates: types as string[], fallback: fallback as 'browser' | 'error' };
  }
  return {
    constraints: constraints === undefined ? true :
      constraintSet(constraints, ['advanced', 'deviceId', 'groupId', ...constraintNames()]) as MediaTrackConstraints,
    mime: format,
    // Web IDL unsigned long conversion otherwise wraps larger values, even to zero.
    audioBitsPerSecond: audioBitsPerSecond === undefined ? undefined : integer(audioBitsPerSecond, 0, 1, 0xffffffff),
    maxBytes: integer(read('maxBytes'), 16 * 1024 * 1024),
    maxActiveMs: integer(read('maxActiveMs'), 300_000),
    initializationTimeoutMs: integer(read('initializationTimeoutMs'), 10_000, 1000, 120_000),
    finalizationTimeoutMs: integer(read('finalizationTimeoutMs'), 10_000, 1000, 120_000),
  };
}
