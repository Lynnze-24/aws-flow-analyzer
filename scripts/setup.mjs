import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

/*
 * A page on this computer that connects the app to GitHub and Google:  npm run setup
 *
 * It creates the GitHub App with everything filled in, takes the Google client's id and secret, and stores both encrypted
 * in AWS (Systems Manager Parameter Store). Nothing is printed or written to a file.
 */
const SITE = process.env.SITE ?? 'https://flow.astrids.dev';
const PROFILE = process.env.AWS_PROFILE ?? 'aung-assistant';
const REGION = process.env.AWS_REGION ?? 'ap-southeast-1';
const PORT = 4020;
const HERE = `http://localhost:${PORT}`;
const state = randomBytes(16).toString('hex');
const done = { github: '', google: '' };

const manifest = {
  name: 'AWS Flow Analyzer',
  url: SITE,
  description: 'Draws a flow chart of the Terraform code in your repositories, new with every push. It can read the repositories you choose, and change nothing.',
  hook_attributes: { url: `${SITE}/webhooks/github`, active: true },
  redirect_url: `${HERE}/github`,
  callback_urls: [`${SITE}/auth/github/callback`],
  setup_url: `${SITE}/auth/github/chosen`,
  setup_on_update: true,
  request_oauth_on_install: false,
  public: true,
  default_permissions: { contents: 'read', metadata: 'read', emails: 'read' },
  default_events: ['push'],
};

async function store(name, value) {
  // signed in through the AWS command line, like Terraform
  const { stdout } = await promisify(execFile)('aws', ['configure', 'export-credentials', '--profile', PROFILE, '--format', 'process']);
  const { AccessKeyId: accessKeyId, SecretAccessKey: secretAccessKey, SessionToken: sessionToken } = JSON.parse(stdout);
  const ssm = new SSMClient({ region: REGION, credentials: { accessKeyId, secretAccessKey, sessionToken } });
  await ssm.send(new PutParameterCommand({ Name: `/aws-flow-analyzer/${name}`, Type: 'SecureString', Overwrite: true, Value: JSON.stringify(value) }));
}

async function createdOnGitHub(code) {
  const reply = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'user-agent': 'aws-flow-analyzer' } });
  if (!reply.ok) throw new Error(`GitHub answered ${reply.status}`);
  const app = await reply.json();
  await store('github', { appId: app.id, slug: app.slug, clientId: app.client_id, clientSecret: app.client_secret, webhookSecret: app.webhook_secret, privateKey: app.pem });
  const missing = Object.entries(manifest.default_permissions).filter(([name, level]) => app.permissions?.[name] !== level);
  console.log(`GitHub App "${app.slug}" is stored.`, missing.length ? `Not granted: ${missing.map(([name]) => name).join(', ')}` : 'All permissions are set.');
  return app.slug;
}

const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (problem = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Set up AWS Flow Analyzer</title>
<style>
  body { font: 17px/1.55 system-ui, sans-serif; background: #15181d; color: #cfd4da; max-width: 640px; margin: 48px auto; padding: 0 20px }
  h1 { font-size: 26px } h2 { font-size: 19px; margin-top: 40px } code { background: #22272e; padding: 2px 6px; border-radius: 4px; word-break: break-all }
  label { display: block; margin: 14px 0 } input { display: block; width: 100%; box-sizing: border-box; margin-top: 4px; padding: 10px; font: inherit; color: inherit; background: #1d2127; border: 1px solid #3a414b; border-radius: 6px }
  button { font: inherit; padding: 10px 18px; border: 0; border-radius: 6px; background: #7fb0d8; color: #11151a; cursor: pointer }
  .done { color: #8fc79a } .problem { color: #e0a08c }
</style>
<h1>Set up AWS Flow Analyzer</h1>
${problem && `<p class="problem">${escape(problem)}</p>`}
<h2>1. GitHub</h2>
${
  done.github
    ? `<p class="done">Done. The GitHub App is “${escape(done.github)}”.</p><p>Next, choose the repositories it may read: <a style="color:#7fb0d8" href="https://github.com/apps/${escape(done.github)}/installations/new">install it on your account</a>.</p>`
    : `<p>This opens GitHub with everything filled in. Press “Create GitHub App” there. The app can only read the repositories you choose later.</p>
<form action="https://github.com/settings/apps/new?state=${state}" method="post"><input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest))}"><button>Continue to GitHub</button></form>`
}
<h2>2. Google</h2>
${
  done.google
    ? '<p class="done">Done. Sign in with Google is ready.</p>'
    : `<p>Paste the two values of the Google client. Its redirect address is <code>${SITE}/auth/google/callback</code>.</p>
<form action="/google" method="post" autocomplete="off"><input type="hidden" name="state" value="${state}">
<label>Client ID<input name="id" required pattern=".+\\.apps\\.googleusercontent\\.com" title="It ends in .apps.googleusercontent.com"></label>
<label>Client secret<input name="secret" type="password" required></label><button>Save</button></form>`
}
<p>The keys go straight to AWS, encrypted. The website uses them within five minutes.</p>`;

createServer(async (request, response) => {
  const url = new URL(request.url, HERE);
  const send = (status, body, headers = {}) => response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', ...headers }).end(body);
  // another website must not reach this page through a name of its own
  if (request.headers.host !== `localhost:${PORT}`) return send(403, 'no');
  try {
    if (request.method === 'GET' && url.pathname === '/') return send(200, page());
    if (request.method === 'GET' && url.pathname === '/github') {
      if (url.searchParams.get('state') !== state) return send(400, page('That link belongs to an earlier start of this page. Please try again.'));
      done.github = await createdOnGitHub(url.searchParams.get('code') ?? '');
      return send(303, '', { location: '/' });
    }
    if (request.method === 'POST' && url.pathname === '/google') {
      const parts = [];
      for await (const part of request) parts.push(part);
      const form = new URLSearchParams(Buffer.concat(parts).toString());
      if (form.get('state') !== state) return send(400, page('Please try again.'));
      await store('google', { clientId: form.get('id').trim(), clientSecret: form.get('secret').trim() });
      console.log('The Google client is stored.');
      done.google = 'yes';
      return send(303, '', { location: '/' });
    }
    send(404, page('That page does not exist.'));
  } catch (error) {
    console.error(error.name, error.message);
    send(500, page(`That did not work: ${error.message}`));
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Open ${HERE}`));
