import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  build: {
    // transformers.js (588 kB, one module) loads only on the first Semantic Search.
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      output: {
        manualChunks: { cytoscape: ['cytoscape'], react: ['react', 'react-dom'] },
      },
    },
  },
  optimizeDeps: {
    exclude: ['@relate/relate-wasm'],
  },
  server: {
    port: 5173,
    fs: {
      allow: ['..'],
    },
  },
});
