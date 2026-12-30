import react from '@vitejs/plugin-react';
import { cp, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const lists = fileURLToPath(new URL('../engine/catalog', import.meta.url));

/** The provider lists are shared with the API, so they are not in public/. */
function providerLists(): Plugin {
  let out = '';
  return {
    name: 'provider-lists',
    configResolved: (config) => void (out = config.build.outDir),
    configureServer(server) {
      server.middlewares.use('/catalog', (req, res, next) => {
        const file = /^\/([\w.-]+\.json)$/.exec((req.url ?? '').split('?')[0])?.[1];
        if (!file) return next();
        readFile(`${lists}/${file}`).then((data) => res.setHeader('content-type', 'application/json').end(data), next);
      });
    },
    closeBundle: () => cp(lists, `${out}/catalog`, { recursive: true }),
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), providerLists()],
  worker: { format: 'es' },
  build: { outDir: fileURLToPath(new URL('../dist/web', import.meta.url)), emptyOutDir: true, target: 'es2023', chunkSizeWarningLimit: 900 },
  server: { port: 5180, proxy: { '/api': 'http://127.0.0.1:5181', '/auth': 'http://127.0.0.1:5181', '/webhooks': 'http://127.0.0.1:5181' } },
});
