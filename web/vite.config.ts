import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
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
