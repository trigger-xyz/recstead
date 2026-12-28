import { mkdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

/** Import paths besides `recstead` itself, and the file each one leads to. */
const PATHS = { core: 'index', react: 'react', wav: 'wav', webm: 'webm' };
await rm('dist', { recursive: true, force: true });

// ES modules in dist, and the same as CommonJS in dist/cjs for Jest and other tools that cannot load a package's ES modules.
// ES2019 is the newest syntax that webpack 4 can read. Older projects do not translate the packages they install.
for (const { format, folder } of /** @type {const} */ ([{ format: 'esm', folder: 'dist' }, { format: 'cjs', folder: 'dist/cjs' }])) {
  // TypeScript 7 compiles. The typescript package stays at 6 only because typescript-eslint needs its JavaScript API.
  execFileSync(process.execPath, ['node_modules/typescript-7/bin/tsc', '--emitDeclarationOnly', '--outDir', folder], { stdio: 'inherit' });
  /** The platform "node" also lists the exports in a way that Node.js finds without running the file. @type {import('esbuild').BuildOptions} */
  const shared = { outdir: folder, bundle: true, format, platform: format === 'esm' ? 'browser' : 'node', target: 'es2019',
    sourcemap: format === 'esm', sourcesContent: true, logLevel: 'info' };
  await build({ ...shared, entryPoints: ['src/index.ts', 'src/webm.ts', 'src/wav.ts'] });
  // The React entry imports the built core instead of bundling a second copy of it.
  await build({ ...shared, entryPoints: ['src/react.ts'], external: ['react'], plugins: [{ name: 'shared-core', setup(bundle) {
    bundle.onResolve({ filter: /^\.\/core\/index\.js$/ }, () => ({ path: './index.js', external: true }));
  } }] });
}
await writeFile('dist/cjs/package.json', '{ "type": "commonjs" }\n');

// Tools that do not read "exports" look for a folder: Jest before 28, older bundlers and TypeScript's "node" resolution.
for (const [folder, file] of Object.entries(PATHS)) {
  await mkdir(folder, { recursive: true });
  await writeFile(`${folder}/package.json`, `${JSON.stringify({ main: `../dist/cjs/${file}.js`, module: `../dist/${file}.js`, types: `../dist/${file}.d.ts`, sideEffects: false }, null, 2)}\n`);
}
