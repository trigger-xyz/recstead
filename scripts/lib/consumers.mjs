// The versions that the documentation names for existing projects. check-consumers.mjs runs them, and
// prepare-release.mjs wants a passing result for each of them.

/**
 * Each compiler with the ways to find a package that it knows. Older projects have "Node" together with CommonJS.
 * "NodeNext" reads a file as an ES module or as CommonJS, depending on the project, so it runs with both.
 */
export const TYPESCRIPT = /** @type {const} */ ([
  { typescript: '4.5.5', moduleResolution: 'Node', module: 'CommonJS' },
  { typescript: '5.0.4', moduleResolution: 'Node', module: 'CommonJS' },
  { typescript: '5.0.4', moduleResolution: 'Bundler', module: 'ESNext' },
  { typescript: '5.0.4', moduleResolution: 'NodeNext', module: 'NodeNext' },
  { typescript: '7.0.2', moduleResolution: 'Bundler', module: 'ESNext' },
  { typescript: '7.0.2', moduleResolution: 'NodeNext', module: 'NodeNext' },
]);

/** Projects that test a component without a browser. Jest 27 does not read "exports" in a package.json. Create React App has it. */
export const EXISTING = /** @type {const} */ ([
  { runner: 'jest', version: '27.5.1', react: '18.2.0' },
  { runner: 'jest', version: '30.5.2', react: '18.2.0' },
  { runner: 'vitest', version: '5.1.2', react: '19.3.1' },
]);
