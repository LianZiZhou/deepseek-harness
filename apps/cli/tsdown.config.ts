import { defineConfig } from 'tsdown'

/**
 * The dsh CLI ships its command, and the profile lifecycle and Host handoff shared with Desktop.
 * Declarations come from `tsc -b` (dts: false), matching every package.
 */
export default defineConfig({
  entry: {
    bin: 'lib/types/installed-bin.js',
    'profile-boot': 'lib/types/profile-boot.js',
    'host-handoff': 'lib/types/host-handoff/index.js',
    'host-handoff-formats': 'lib/types/host-handoff/formats.js',
  },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: ['lib/*.js'],
})
