import { defineConfig } from 'vite';
import { directServer } from './tools/direct-server.js';

export default defineConfig({
  base: './',
  plugins: [directServer()],
  server: { port: 5173, strictPort: false, host: '127.0.0.1' },
  // 场景（three.js 和全部着色器）单独成块，页面先出载入画面再去取它
  build: { target: 'es2022', chunkSizeWarningLimit: 1100 },
});
