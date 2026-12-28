import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** @typedef {{ path: string; type: string; target?: string; content?: string }} RegistryFile */
/** @typedef {{ name: string; files: RegistryFile[]; dependencies?: string[] }} RegistryItem */

/**
 * The components as shadcn's command line reads them from a website, by file name: `registry` is the list,
 * and every component has a file of its own with its source in it.
 * @param {string} root
 * @returns {Promise<Record<string, object>>}
 */
export async function registryFiles(root) {
  /** @type {{ items: RegistryItem[] }} */
  const registry = JSON.parse(await readFile(join(root, 'registry.json'), 'utf8'));
  /** @type {Record<string, object>} */
  const result = { registry };
  for (const item of registry.items) {
    const files = await Promise.all(item.files.map(async file => ({ ...file, content: (await readFile(join(root, file.path), 'utf8')).replaceAll('\r\n', '\n') })));
    result[item.name] = { $schema: 'https://ui.shadcn.com/schema/registry-item.json', ...item, files };
  }
  return result;
}
