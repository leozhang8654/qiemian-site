import { defineConfig } from 'vite';
import { directServer } from './tools/direct-server.js';

export default defineConfig({
  base: './',
  plugins: [directServer()],
  server: { port: 5173, strictPort: false, host: '127.0.0.1' },
  // proto.js 在顶层 await 模型
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
