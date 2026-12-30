import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The same static build can run at the domain root or under a Pages project.
  base: './',
  server: {
    host: true,
    proxy: {
      '/api/leaderboard': 'http://127.0.0.1:8787',
    },
  },
  preview: {
    host: true,
  },
  build: {
    chunkSizeWarningLimit: 3500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@babylonjs/core/')) return 'babylon'
        },
      },
    },
  },
  test: { testTimeout: 60_000, dir: 'src' },
})
