import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: { outDir: path.resolve(__dirname, 'out-ui'), emptyOutDir: true },
});
