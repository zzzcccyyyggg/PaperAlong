import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import { notices } from './scripts/notices.mjs';
import react from '@vitejs/plugin-react';
import { makeApi, modelConfig } from './server/assist.mjs';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    {
      name: 'paperalong-local-api',
      generateBundle() {
        for (const name of ['LICENSE', 'NOTICE']) {
          this.emitFile({ type: 'asset', fileName: name + '.txt', source: readFileSync(name, 'utf8') });
        }
        this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt', source: notices() });
      },
      configureServer(server) {
        const api = makeApi(modelConfig(loadEnv(mode, process.cwd(), 'PAPERALONG_')));
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith('/api/')) void api(req, res);
          else next();
        });
      },
    },
  ],
  server: { host: '127.0.0.1', cors: false },
  build: { target: 'es2022' },
}));
