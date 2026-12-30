/* Stand-ins for AWS, GitHub and Google, for the tests and for running the site on this computer. */
import { generateKeyPairSync } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { pack } from 'tar-stream';
import type { SourceFile } from '../engine/src/index.ts';
import type { App, Job, Secrets } from '../api/src/app.ts';
import { Problem } from '../api/src/http.ts';
import { memory } from '../api/src/store.ts';

export interface FakeRepo {
  id: number;
  name: string;
  private: boolean;
  installation: number;
  /** newest last */
  commits: { sha: string; message: string; files: SourceFile[] }[];
}
export interface FakePerson {
  id: number;
  login: string;
  name: string | null;
  emails: { email: string; primary: boolean; verified: boolean }[];
  /** repositories this person may read */
  repos: number[];
}

export const KEYS = generateKeyPairSync('rsa', { modulusLength: 2048 });

export async function archive(folder: string, files: SourceFile[]) {
  const tar = pack();
  tar.entry({ name: 'pax_global_header', type: 'pax-global-header', pax: { comment: 'x' } } as never);
  tar.entry({ name: `${folder}/`, type: 'directory' });
  for (const f of files) tar.entry({ name: `${folder}/${f.path}` }, f.text);
  tar.finalize();
  const parts: Buffer[] = [];
  for await (const part of tar) parts.push(part as Buffer);
  return gzipSync(Buffer.concat(parts));
}

const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

export function fakes(site = 'https://flow.test') {
  const { table, files, items, objects } = memory();
  const repos: FakeRepo[] = [];
  const people: Record<string, FakePerson> = {};
  const google: Record<string, Record<string, unknown>> = {};
  const accounts = new Map<string, { password: string; confirmed: boolean; sub: string }>();
  const jobs: Job[] = [];
  /** everything that was asked, for checking that keys stay where they belong */
  const asked: { url: string; token?: string }[] = [];
  const secrets: Secrets = {
    github: { appId: 7, slug: 'flow-test', clientId: 'gh', clientSecret: 'gh-secret', webhookSecret: 'hook', privateKey: KEYS.privateKey.export({ type: 'pkcs1', format: 'pem' }) as string },
    google: { clientId: 'goog', clientSecret: 'goog-secret' },
  };

  const web = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '');
    asked.push({ url, token });
    const { host, pathname, searchParams } = new URL(url);
    if (host === 'oauth2.googleapis.com') {
      const code = new URLSearchParams(String(init.body)).get('code')!;
      if (!google[code]) return reply({ error: 'invalid_grant' }, 400);
      return reply({ id_token: `x.${Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'goog', exp: Date.now() / 1000 + 600, ...google[code] })).toString('base64url')}.x` });
    }
    if (host === 'github.com' && pathname === '/login/oauth/access_token') {
      const code = new URLSearchParams(String(init.body)).get('code')!;
      return reply(people[code] ? { access_token: `user-${code}` } : { error: 'bad_verification_code' });
    }
    if (host !== 'api.github.com') throw new Error(`the tests do not know ${url}`);

    const person = people[token?.replace(/^user-/, '') ?? ''];
    if (pathname === '/user') return person ? reply({ id: person.id, login: person.login, name: person.name }) : reply({}, 401);
    if (pathname === '/user/emails') return person ? reply(person.emails) : reply({}, 401);
    const mine = repos.filter((r) => person?.repos.includes(r.id));
    if (pathname === '/user/installations') return reply({ installations: [...new Set(mine.map((r) => r.installation))].map((id) => ({ id })) });
    const [, installation] = /^\/user\/installations\/(\d+)\/repositories$/.exec(pathname) ?? [];
    if (installation) return reply({ repositories: searchParams.get('page') === '1' ? mine.filter((r) => r.installation === Number(installation)).map((r) => ({ id: r.id, full_name: r.name, private: r.private })) : [] });
    const [, access] = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(pathname) ?? [];
    if (access) {
      const { repository_ids: [id] } = JSON.parse(String(init.body));
      return repos.some((r) => r.id === id && r.installation === Number(access)) ? reply({ token: `repo-${id}` }, 201) : reply({}, 404);
    }
    const [, name, rest = ''] = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(pathname) ?? [];
    const repo = repos.find((r) => r.name === name);
    if (!repo || (repo.private && token !== `repo-${repo.id}`)) return reply({}, 404);
    if (!rest) return reply({ id: repo.id, full_name: repo.name, default_branch: 'main' });
    if (rest.startsWith('/commits/')) {
      const newest = repo.commits.at(-1);
      return newest ? reply({ sha: newest.sha, commit: { message: newest.message, author: { name: 'Ada' } } }) : reply({}, 409);
    }
    const [, login] = /^\/collaborators\/([^/]+)\/permission$/.exec(rest) ?? [];
    if (login) return reply({ permission: Object.values(people).some((p) => p.login === login && p.repos.includes(repo.id)) ? 'write' : 'none' });
    const commit = repo.commits.find((c) => rest === `/tarball/${c.sha}`);
    return commit ? new Response(await archive(`${name.replace('/', '-')}-${commit.sha.slice(0, 7)}`, commit.files)) : reply({}, 404);
  };

  const wrong = () => new Problem(401, 'The email address or the password is not right.');
  const app: App = {
    site,
    originKey: 'origin',
    showcase: 'Lynnze-24/aung-assistant',
    table,
    files,
    secrets: async () => secrets,
    draw: async (job) => void jobs.push(structuredClone(job)),
    fetch: web as typeof fetch,
    passwords: {
      async signUp(email, password) {
        if (accounts.has(email)) throw new Problem(409, 'This email address has an account already. Sign in instead.');
        accounts.set(email, { password, confirmed: false, sub: `sub-${accounts.size + 1}` });
        return { confirm: true };
      },
      async confirm(email, code) {
        const account = accounts.get(email);
        if (!account || code !== '123456') throw new Problem(400, 'That code is not right. Please check it.');
        account.confirmed = true;
      },
      async resend() {},
      async signIn(email, password) {
        const account = accounts.get(email);
        if (!account || account.password !== password) throw wrong();
        if (!account.confirmed) throw new Problem(403, 'Confirm your email address first.', 'confirm');
        return account.sub;
      },
      async forgot(email) {
        if (!accounts.has(email)) throw wrong();
      },
      async reset(email, code, password) {
        const account = accounts.get(email);
        if (!account || code !== '123456') throw new Problem(400, 'That code is not right. Please check it.');
        Object.assign(account, { password, confirmed: true });
      },
      async remove(email) {
        accounts.delete(email);
      },
    },
  };
  return { app, table, files, items, objects, repos, people, google, accounts, jobs, asked, secrets };
}
