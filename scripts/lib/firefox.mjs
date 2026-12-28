import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * For firefox.launch(). On macOS 27, Playwright's Firefox stops with "Could not find profile folder", unless it gets
 * a home folder of its own. Elsewhere this changes nothing.
 * @returns {{ env?: NodeJS.ProcessEnv }}
 */
export function firefoxHome() {
  if (process.platform !== 'darwin') return {};
  const home = process.env.CFFIXED_USER_HOME ?? join(tmpdir(), 'recstead-firefox');
  mkdirSync(home, { recursive: true });
  return { env: { ...process.env, CFFIXED_USER_HOME: home } };
}
