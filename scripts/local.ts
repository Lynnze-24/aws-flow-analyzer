import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { fakes } from '../test/fakes.ts';
import { read } from '../api/src/http.ts';
import { route } from '../api/src/router.ts';
import { drawJob, drawShowcase } from '../api/src/draw.ts';
import { openCatalog, readFolder } from './chart.ts';

/*
 * The API on this computer, with everything kept in memory: npm run local, and npm run dev for the website.
 * Signing in with GitHub or Google works at once and is not real. The code in emails is always 123456.
 */
const SITE = 'http://localhost:5180';
const all = fakes(SITE);
const { app } = all;
app.originKey = undefined;
const catalog = await openCatalog();
app.draw = async (job) => void setTimeout(() => void drawJob(app, catalog, job, true), 1500);

const assistant = await readFolder(new URL('../test/fixtures/personal-assistant', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const commit = (n: number, message: string, files = assistant) => ({ sha: n.toString(16).padStart(40, 'a1b2c3d4'), message, files });
all.repos.push(
  { id: 1, name: app.showcase, private: false, installation: 11, commits: [commit(1, 'Book a meeting from the chat')] },
  { id: 2, name: 'ada/shop', private: true, installation: 11, commits: [commit(2, 'First version', assistant.filter((f) => /api|lambda|main/.test(f.path)))] },
  { id: 3, name: 'ada/website', private: false, installation: 11, commits: [commit(3, 'Empty', [])] },
);
all.people.local = { id: 1, login: 'ada', name: 'Ada', emails: [{ email: 'ada@example.com', primary: true, verified: true }], repos: [1, 2, 3] };
all.google.local = { sub: '1', email: 'ada@example.com', email_verified: true, name: 'Ada' };
await drawShowcase(app);

createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const url = new URL(req.url!, SITE);
  const reply = await route(
    app,
    read({
      rawPath: url.pathname,
      queryStringParameters: Object.fromEntries(url.searchParams),
      headers: req.headers,
      cookies: req.headers.cookie?.split('; '),
      body: Buffer.concat(parts).toString('base64'),
      isBase64Encoded: true,
      requestContext: { http: { method: req.method, sourceIp: '127.0.0.1' } },
    } as never),
  );
  const headers = { ...(reply.headers as Record<string, string>) };
  const away = /^https:\/\/(accounts\.google\.com|github\.com)\/.*[?&]state=([^&]+)/.exec(headers.location ?? '');
  if (away) headers.location = `/auth/${away[1] === 'github.com' ? 'github' : 'google'}/callback?code=local&state=${away[2]}`;
  const body = Buffer.from(reply.body ?? '', reply.isBase64Encoded ? 'base64' : 'utf8');
  const zipped = headers['content-encoding'] === 'gzip';
  delete headers['content-encoding'];
  res.writeHead(reply.statusCode!, { ...headers, ...(reply.cookies && { 'set-cookie': reply.cookies }) }).end(zipped ? gunzipSync(body) : body);
}).listen(5181, '127.0.0.1', () => console.log('API on http://127.0.0.1:5181'));
