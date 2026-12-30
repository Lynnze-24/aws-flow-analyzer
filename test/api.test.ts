import assert from 'node:assert/strict';
import { createHmac, createVerify } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import type { ChartData, ProjectPage, RepoList } from '../shared/api.ts';
import { LIMITS } from '../shared/api.ts';
import { drawJob, drawShowcase, unpackArchive } from '../api/src/draw.ts';
import { appToken } from '../api/src/github.ts';
import type { Reply } from '../api/src/http.ts';
import { read } from '../api/src/http.ts';
import { route } from '../api/src/router.ts';
import { openCatalog } from '../scripts/chart.ts';
import { archive, fakes, KEYS } from './fakes.ts';

const SITE = 'https://flow.test';
const catalog = await openCatalog();
const CODE = 'resource "aws_s3_bucket" "files" {}\nresource "aws_lambda_function" "f" {\n  environment {\n    variables = { B = aws_s3_bucket.files.id }\n  }\n}\n';

function world() {
  const all = fakes(SITE);
  /** A browser: it keeps its cookies. */
  const browser = () => {
    const cookies = new Map<string, string>();
    const ask = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
      const { pathname, searchParams } = new URL(url, SITE);
      const reply = await route(
        all.app,
        read({
          rawPath: pathname,
          queryStringParameters: Object.fromEntries(searchParams),
          headers: { 'x-origin-key': 'origin', 'cloudfront-viewer-address': '203.0.113.9:443', ...(method !== 'GET' && { origin: SITE }), ...headers },
          cookies: [...cookies].map(([k, v]) => `${k}=${v}`),
          body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
          isBase64Encoded: false,
          requestContext: { http: { method, sourceIp: '10.0.0.1' } },
        } as never),
      );
      for (const cookie of reply.cookies ?? []) {
        const [, name, value, age] = /^([^=]+)=([^;]*);.*Max-Age=(\d+)/.exec(cookie)!;
        assert.match(cookie, /; Secure; HttpOnly; SameSite=Lax$/);
        age === '0' ? cookies.delete(name) : cookies.set(name, value);
      }
      return reply;
    };
    const data = async <T = Record<string, unknown>>(method: string, url: string, body?: unknown) => {
      const reply = await ask(method, url, body);
      const text = reply.headers?.['content-encoding'] === 'gzip' ? gunzipSync(Buffer.from(reply.body!, 'base64')).toString() : reply.body!;
      return { status: reply.statusCode, ...JSON.parse(text) } as T & { status: number; error?: string; code?: string };
    };
    /** Goes to Google or GitHub and comes back with this code. */
    const via = async (way: string, code: string, next = '/projects') => {
      const away = await ask('GET', `/auth/${way}?next=${encodeURIComponent(next)}`);
      const state = new URL(String(away.headers!.location)).searchParams.get('state');
      return ask('GET', `/auth/${way}/callback?code=${code}&state=${state}`);
    };
    return { ask, data, via, cookies };
  };
  const ada = { id: 5, login: 'ada', name: 'Ada', emails: [{ email: 'Ada@Example.com', primary: true, verified: true }], repos: [1, 2] };
  all.people.ada = ada;
  all.google.ada = { sub: 'g1', email: 'ada@example.com', email_verified: true, name: 'Ada L' };
  all.repos.push(
    { id: 1, name: 'ada/shop', private: true, installation: 11, commits: [{ sha: 'a'.repeat(40), message: 'First\n\nmore', files: [{ path: 'main.tf', text: CODE }, { path: 'terraform.tfvars', text: 'password = "secret"' }, { path: 'app.js', text: 'x' }] }] },
    { id: 2, name: 'ada/open', private: false, installation: 11, commits: [{ sha: 'b'.repeat(40), message: 'One', files: [] }] },
    { id: 3, name: 'bob/secret', private: true, installation: 12, commits: [{ sha: 'c'.repeat(40), message: 'Hidden', files: [] }] },
  );
  const drawAll = async () => {
    for (const job of all.jobs.splice(0)) await drawJob(all.app, catalog, job, true);
  };
  const push = (repo: number, sha: string, message: string, extra: Record<string, unknown> = {}, secret = 'hook', delivery = sha) => {
    const { name, private: hidden, installation } = all.repos.find((r) => r.id === repo)!;
    const body = JSON.stringify({ ref: 'refs/heads/main', head_commit: { id: sha, message, author: { name: 'Ada' } }, repository: { id: repo, full_name: name, private: hidden, default_branch: 'main' }, installation: { id: installation }, ...extra });
    return browser().ask('POST', '/webhooks/github', body, { origin: '', 'x-github-event': 'push', 'x-github-delivery': delivery, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` });
  };
  return { ...all, browser, drawAll, push };
}

test('email and password: sign up, confirm, sign in, reset, sign out', async () => {
  const { browser } = world();
  const me = browser();
  const [email, password] = ['eve@example.com', 'a long password'];
  assert.equal((await me.data('POST', '/auth/signup', { email, password: 'short' })).status, 400);
  assert.deepEqual(await me.data('POST', '/auth/signup', { email, password }), { status: 200, confirm: true });
  assert.equal((await me.data('POST', '/auth/signin', { email, password })).code, 'confirm');
  assert.equal((await me.data('POST', '/auth/confirm', { email, code: '000000', password })).status, 400);
  assert.equal((await me.data('POST', '/auth/confirm', { email: 'EVE@example.com ', code: '123456', password })).signedIn, true);
  const { user } = await me.data<{ user: { email: string; ways: string[] } }>('GET', '/api/me');
  assert.deepEqual([user.email, user.ways], [email, ['password']]);
  await me.data('POST', '/auth/signout', {});
  assert.equal(me.cookies.size, 0);
  assert.equal((await me.data('GET', '/api/me')).user, null);
  assert.equal((await me.data('POST', '/auth/signin', { email, password: 'wrong password' })).status, 401);
  // the same answer for an address without an account
  assert.deepEqual(await me.data('POST', '/auth/forgot', { email }), await me.data('POST', '/auth/forgot', { email: 'nobody@example.com' }));
  assert.equal((await me.data('POST', '/auth/reset', { email, code: '123456', password: 'another password' })).signedIn, true);
  assert.equal((await me.data('GET', '/api/projects')).status, 200);
});

test('the same confirmed address is one account, whichever way someone signs in', async () => {
  const { browser, people, google, items } = world();
  const ids: string[] = [];
  for (const way of ['google', 'github']) {
    const me = browser();
    assert.equal((await me.via(way, 'ada')).headers!.location, `${SITE}/projects`);
    ids.push((await me.data<{ user: { id: string } }>('GET', '/api/me')).user.id);
  }
  assert.equal(ids[0], ids[1]);
  assert.equal([...items.values()].filter((i) => i.sk === 'user').length, 1);

  // an address that is not confirmed gives nothing
  people.eve = { id: 6, login: 'eve', name: null, emails: [{ email: 'ada@example.com', primary: true, verified: false }], repos: [] };
  google.eve = { sub: 'g2', email: 'ada@example.com', email_verified: false };
  for (const way of ['google', 'github']) assert.match(String((await browser().via(way, 'eve')).headers!.location), /problem=email/);

  // a GitHub account that belongs to someone else can't be added
  google.bob = { sub: 'g3', email: 'bob@example.com', email_verified: true };
  const bob = browser();
  await bob.via('google', 'bob');
  assert.match(String((await bob.via('github', 'ada')).headers!.location), /problem=taken/);
});

test('a sign-in must end in the browser where it began', async () => {
  const { browser, google } = world();
  const [me, other] = [browser(), browser()];
  const state = new URL(String((await other.ask('GET', '/auth/google')).headers!.location)).searchParams.get('state');
  assert.match(String((await me.ask('GET', `/auth/google/callback?code=ada&state=${state}`)).headers!.location), /problem=expired/);
  assert.equal(me.cookies.size, 0);
  google.old = { sub: 'g9', email: 'x@example.com', email_verified: true, aud: 'another site' };
  assert.match(String((await me.via('google', 'old')).headers!.location), /problem=other/);
  for (const next of ['https://evil.test', '//evil.test', '/\\evil.test']) assert.equal((await browser().via('google', 'ada', next)).headers!.location, `${SITE}/projects`);
});

test('requests from other websites and around CloudFront are refused', async () => {
  const { browser } = world();
  const me = browser();
  await me.via('google', 'ada');
  assert.equal((await me.ask('POST', '/api/projects', { name: 'x', files: [] }, { origin: 'https://evil.test' })).statusCode, 403);
  assert.equal((await me.ask('GET', '/api/me', undefined, { 'x-origin-key': 'wrong' })).statusCode, 403);
  assert.equal((await me.ask('POST', '/auth/constructor', {})).statusCode, 404);
});

test('code from the editor is saved, and only its owner sees it', async () => {
  const { browser, google, objects } = world();
  const me = browser();
  assert.equal((await me.data('POST', '/api/projects', { name: 'x', files: [{ path: 'main.tf', text: '' }] })).status, 401);
  await me.via('google', 'ada');
  const files = [{ path: 'main.tf', text: CODE }];
  for (const path of ['../x.tf', '/x.tf', 'x.exe', 'a\\b.tf', '']) assert.equal((await me.data('POST', '/api/projects', { name: 'x', files: [{ path, text: '' }] })).status, 400, path);
  const { project } = await me.data<{ project: { id: string } }>('POST', '/api/projects', { name: 'Shop', files });
  assert.deepEqual((await me.data<ChartData>('GET', `/api/projects/${project.id}/charts/code`)).files, files);
  assert.equal((await me.data('PUT', `/api/projects/${project.id}`, { name: 'Shop 2', files: [{ path: 'a.tf', text: 'x' }] })).status, 200);
  assert.deepEqual((await me.data<ChartData>('GET', `/api/projects/${project.id}/charts/code`)).files, [{ path: 'a.tf', text: 'x' }]);

  google.bob = { sub: 'g3', email: 'bob@example.com', email_verified: true };
  const bob = browser();
  await bob.via('google', 'bob');
  for (const who of [bob, browser()]) {
    assert.equal((await who.data('GET', `/api/projects/${project.id}`)).status, 404);
    assert.equal((await who.data('GET', `/api/projects/${project.id}/charts/code`)).status, 404);
  }
  assert.equal((await bob.data('DELETE', `/api/projects/${project.id}`)).status, 404);
  assert.equal((await me.data('DELETE', `/api/projects/${project.id}`)).status, 200);
  assert.equal(objects.size, 0);
  assert.deepEqual((await me.data('GET', '/api/projects')).projects, []);
  for (let i = 0; i < LIMITS.projects; i++) assert.equal((await me.data('POST', '/api/projects', { name: 'x', files })).status, 201);
  assert.equal((await me.data('POST', '/api/projects', { name: 'x', files })).status, 409);
});

test('every push to a connected repository makes a new chart', async () => {
  const { browser, drawAll, push, repos, jobs, asked, objects, people } = world();
  const me = browser();
  await me.via('google', 'ada');
  assert.equal((await me.data<RepoList>('GET', '/api/repos')).repos, null);
  await me.via('github', 'ada', '/connect');
  const { repos: mine } = await me.data<RepoList>('GET', '/api/repos');
  assert.deepEqual(mine!.map((r) => r.name), ['ada/open', 'ada/shop']);
  assert.equal((await me.data('POST', '/api/projects', { repo: 3 })).status, 409, 'a repository of someone else');

  const { project } = await me.data<{ project: { id: string } }>('POST', '/api/projects', { repo: 1 });
  const page = () => me.data<ProjectPage>('GET', `/api/projects/${project.id}`);
  assert.equal((await page()).charts[0].state, 'waiting');
  await drawAll();
  const first = (await page()).charts[0];
  assert.deepEqual([first.state, first.services, first.resources, first.commit!.message], ['ready', 2, 2, 'First']);
  const data = await me.data<ChartData>('GET', `/api/projects/${project.id}/charts/${first.id}`);
  assert.deepEqual(data.files.map((f) => f.path), ['main.tf'], 'values and other files are not read');
  assert.equal(data.flows[0].edges.length, 1);

  repos[0].commits.push({ sha: 'd'.repeat(40), message: 'Add a queue', files: [{ path: 'main.tf', text: `${CODE}resource "aws_sqs_queue" "q" {}` }] });
  assert.equal((await push(1, 'd'.repeat(40), 'Add a queue', { ref: 'refs/heads/feature/queue' })).statusCode, 202);
  await push(1, 'd'.repeat(40), 'Add a queue'); // the same delivery again
  assert.equal(jobs.length, 1);
  await drawAll();
  const { charts, project: after } = await page();
  assert.deepEqual(charts.map((c) => [c.commit!.message, c.commit!.branch, c.services]), [['Add a queue', 'feature/queue', 3], ['First', 'main', 2]]);
  assert.equal(after.latest!.id, charts[0].id);
  assert.equal(objects.size, 2, 'the older chart is still there');

  // not signed, a deleted branch, a tag, an unknown repository
  assert.equal((await push(1, 'e'.repeat(40), 'x', {}, 'wrong')).statusCode, 401);
  await push(1, 'e'.repeat(40), 'x', { deleted: true, head_commit: null });
  await push(1, 'e'.repeat(40), 'x', { ref: 'refs/tags/v1' });
  await push(3, 'e'.repeat(40), 'x');
  assert.equal(jobs.length, 0);

  // the owner of the project lost access on GitHub
  people.ada.repos = [2];
  await push(1, 'd'.repeat(40), 'Again', {}, 'hook', 'other');
  await drawAll();
  const lost = await page();
  assert.equal(lost.charts[0].state, 'failed');
  assert.ok(lost.project.disconnected);

  // the key of a person is only used to list repositories, and code is read with a key for that one repository
  const tokens = asked.filter((a) => a.url.includes('/tarball/')).map((a) => a.token);
  assert.deepEqual([...new Set(tokens)], ['repo-1']);
  assert.ok(![...world().items.values()].some((i) => JSON.stringify(i).includes('user-ada')));
});

test('taking the access back on GitHub shows on the project, and a push after connecting again clears it', async () => {
  const { browser, app, push, drawAll } = world();
  const me = browser();
  await me.via('github', 'ada');
  const { project } = await me.data<{ project: { id: string } }>('POST', '/api/projects', { repo: 1 });
  const event = JSON.stringify({ action: 'removed', repositories_removed: [{ id: 1 }], installation: { id: 11 } });
  await browser().ask('POST', '/webhooks/github', event, { 'x-github-event': 'installation_repositories', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'hook').update(event).digest('hex')}` });
  assert.ok((await app.table.get(`project#${project.id}`, 'project'))!.disconnected);
  await push(1, 'a'.repeat(40), 'Back');
  await drawAll();
  assert.equal((await app.table.get(`project#${project.id}`, 'project'))!.disconnected, undefined);
});

test('the Personal Assistant is on the front page for everyone, and follows its main branch', async () => {
  const { app, browser, drawAll, repos, push, jobs } = world();
  repos.push({ id: 9, name: 'Lynnze-24/aung-assistant', private: false, installation: 13, commits: [{ sha: '1'.repeat(40), message: 'Now', files: [{ path: 'infra/main.tf', text: CODE }] }] });
  await drawShowcase(app);
  await drawAll();
  const visitor = browser();
  const page = () => visitor.data<ProjectPage>('GET', '/api/projects/personal-assistant');
  const { charts, own, project } = await page();
  assert.deepEqual([charts.length, charts[0].state, own, project.name], [1, 'ready', false, 'Personal Assistant']);
  assert.equal((await visitor.data<ChartData>('GET', `/api/projects/personal-assistant/charts/${charts[0].id}`)).flows[0].root, 'infra');
  // a deployment draws the same commit again, without a second entry
  await drawShowcase(app);
  await drawAll();
  assert.equal((await page()).charts.length, 1);

  repos.at(-1)!.commits.push({ sha: '2'.repeat(40), message: 'Next', files: [{ path: 'infra/main.tf', text: CODE }] });
  await push(9, '2'.repeat(40), 'Next', { ref: 'refs/heads/try' }, 'hook', 'on the branch');
  assert.equal(jobs.length, 0, 'only the main branch');
  await push(9, '2'.repeat(40), 'Next');
  await drawAll();
  assert.deepEqual((await page()).charts.map((c) => c.commit!.message), ['Next', 'Now']);

  // nobody can change it, signed in or not
  for (const who of [visitor, browser()]) {
    if (who !== visitor) await who.via('google', 'ada');
    for (const [method, body] of [['PUT', { name: 'x' }], ['DELETE', undefined]] as const) assert.ok([401, 404].includes((await who.data(method, '/api/projects/personal-assistant', body)).status));
  }
});

test('only the newest charts are kept', async () => {
  const { browser, app, push, drawAll, objects } = world();
  const me = browser();
  await me.via('github', 'ada');
  const { project } = await me.data<{ project: { id: string } }>('POST', '/api/projects', { repo: 1 });
  for (let i = 0; i < LIMITS.charts + 3; i++) await push(1, 'a'.repeat(40), `Push ${i}`, {}, 'hook', `n${i}`);
  await drawAll();
  assert.equal((await app.table.list(`project#${project.id}`, 'chart#')).length, LIMITS.charts);
  assert.equal(objects.size, LIMITS.charts);
});

test('when GitHub does not answer, the chart is tried again before it fails', async () => {
  const { browser, app, jobs } = world();
  const me = browser();
  await me.via('github', 'ada');
  const { project } = await me.data<{ project: { id: string } }>('POST', '/api/projects', { repo: 1 });
  const real = app.fetch;
  app.fetch = (async (url: string, init: RequestInit) => (url.includes('/tarball/') ? new Response('', { status: 502 }) : real(url, init))) as typeof fetch;
  await assert.rejects(drawJob(app, catalog, jobs[0], false));
  await drawJob(app, catalog, jobs[0], true);
  const page = await me.data<ProjectPage>('GET', `/api/projects/${project.id}`);
  assert.equal(page.charts[0].state, 'failed');
  assert.match(page.charts[0].problem!, /next push/);
});

test('deleting the account deletes everything about it', async () => {
  const { browser, items, objects, drawAll } = world();
  const [me, phone] = [browser(), browser()];
  await me.via('google', 'ada');
  await phone.via('github', 'ada');
  await me.data('POST', '/api/projects', { name: 'x', files: [{ path: 'main.tf', text: CODE }] });
  await phone.data('POST', '/api/projects', { repo: 1 });
  await drawAll();
  assert.equal((await me.data('DELETE', '/api/me')).status, 200);
  assert.equal(objects.size, 0);
  assert.equal((await phone.data('GET', '/api/me')).user, null, 'the phone is signed out too');
  const left = [...items.values()].filter((i) => !/^(count|delivery|session)#/.test(i.pk));
  assert.deepEqual(left, []);
});

test('too many tries are stopped', async () => {
  const { browser } = world();
  const statuses: number[] = [];
  for (let i = 0; i < 14; i++) statuses.push((await browser().data('POST', '/auth/signin', { email: 'eve@example.com', password: `guess ${i}` })).status);
  assert.deepEqual([statuses[11], statuses[12]], [401, 429]);
});

test('the archive of a commit: only Terraform files, within the limits', async () => {
  const many = Array.from({ length: LIMITS.files + 5 }, (_, i) => ({ path: `m${i}/main.tf`, text: '# x' }));
  const body = (files: { path: string; text: string }[]) => new Response(new Uint8Array(files.length ? packed.get(files)! : [])).body!;
  const packed = new Map<unknown, Buffer>();
  const mixed = [{ path: 'infra/a.tf', text: 'ä' }, { path: '.terraform/modules/x/main.tf', text: 'x' }, { path: 'prod.auto.tfvars', text: 'x' }, { path: 'terraform.tfstate', text: '{}' }, { path: 'b.tf.json', text: '{}' }];
  for (const files of [many, mixed]) packed.set(files, await archive('o-r-1234567', files));
  assert.deepEqual((await unpackArchive(body(mixed))).files, [{ path: 'b.tf.json', text: '{}' }, { path: 'infra/a.tf', text: 'ä' }]);
  const { files, skipped } = await unpackArchive(body(many));
  assert.deepEqual([files.length, skipped], [LIMITS.files, 5]);
});

test('the key for GitHub is signed the way GitHub wants it', () => {
  const token = appToken({ appId: 7, privateKey: KEYS.privateKey.export({ type: 'pkcs1', format: 'pem' }) as string } as never, 1000);
  const [head, body, signature] = token.split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(KEYS.publicKey, signature, 'base64url'));
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url').toString()), { iat: 940, exp: 1540, iss: '7' });
});
