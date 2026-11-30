import react from '@vitejs/plugin-react';

const upstream = `http://127.0.0.1:${process.env.TURNOFLOW_API_PORT ?? '3000'}`;
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': upstream, '/healthz': upstream } },
});
