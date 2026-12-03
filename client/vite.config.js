import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In dev, forward /api calls to the Express server so the browser sees one origin
// (same as production, where Express serves the built client).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
})
