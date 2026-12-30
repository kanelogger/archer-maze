import { build } from 'vite'

await build({
  configFile: false,
  publicDir: false,
  build: {
    ssr: 'scripts/lighthouse/verify.mjs',
    outDir: 'output/leaderboard',
    emptyOutDir: false,
    rollupOptions: { output: { entryFileNames: 'verify.mjs' } },
  },
})
