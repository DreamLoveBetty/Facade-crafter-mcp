import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { facadeBridgePlugin } from './bridge/viteBridgePlugin';

export default defineConfig({
  plugins: [react(), facadeBridgePlugin()],
  server: {
    port: 5188,
    strictPort: true,
    open: false,
  },
  preview: {
    port: 5188,
    strictPort: true,
  },
});
