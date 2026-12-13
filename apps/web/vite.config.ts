import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react(), {
    // The shared HTML points to esbuild output. Vite loads CSS through main.tsx.
    name: 'web-source-entry',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html
        .replace('<link rel="stylesheet" href="/main.css" />', '')
        .replace('src="/main.js"', 'src="/src/main.tsx"'),
    },
  }],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:8989', changeOrigin: true } },
  },
  build: { outDir: 'dist', emptyOutDir: true },
})
