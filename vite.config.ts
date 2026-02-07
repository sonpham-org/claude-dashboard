import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  root: 'src/frontend',
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/hook': 'http://localhost:19832',
      '/api': 'http://localhost:19832',
      '/ws': {
        target: 'ws://localhost:19832',
        ws: true,
      },
    },
  },
  test: {
    root: '.',
    include: ['src/**/*.test.{js,ts}'],
  },
})
