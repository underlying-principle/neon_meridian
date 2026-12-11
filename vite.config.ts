import { defineConfig } from 'vite'
import playgamaBridge from '@playgama/bridge/vite'

// Playgama: the Bridge SDK script must be the first script in <head> and everything the game
// needs must ship inside the archive (no CDN), so the SDK is bundled in "local" mode.
export default defineConfig({
  base: './',
  publicDir: 'public',
  plugins: [playgamaBridge({ mode: 'local' })],
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 3000,
    modulePreload: { polyfill: false },
  },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
})
