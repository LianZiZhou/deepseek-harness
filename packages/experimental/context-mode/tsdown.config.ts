import { defineConfig } from 'tsdown'

/** Separate bundles keep the Worker loadable without source files; the context-mode package stays an external dependency. */
export default defineConfig(['index', 'worker', 'sync-worker'].map(entry => ({
  entry: [`lib/types/${entry}.js`],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  outputOptions: { inlineDynamicImports: true },
})))
