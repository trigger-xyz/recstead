import { availableParallelism, totalmem } from 'node:os';

/**
 * How many browser tests to run at once. Three processors and 2 GiB for each: a machine that is too busy
 * records and plays with gaps, so a small one runs them one by one.
 */
export const browserWorkers = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 3), Math.floor(totalmem() / 2 ** 31)));
