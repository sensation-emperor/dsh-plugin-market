import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  outDir: 'lib',
  dts: true,
  clean: true,
  sourcemap: true,
  fixedExtension: false,
  outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
  // The host runtime supplies the DSH packages; never bundle them.
  deps: {
    neverBundle: [/^@deepseek-ai(\/.*)?$/, /^node:/],
  },
})