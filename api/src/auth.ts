/* Who is there: sessions, and the three ways to sign in. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Repo, User, Way } from '../../shared/api.ts';
import type { App } from './app.ts';
import { body, cookie, json, Problem, redirect, text, type Reply, type Request } from './http.ts';
import { ask, reposOf } from './github.ts';
import { limit } from './limits.ts';
import { removeAllProjects } from './projects.ts';
import { now, type Item } from './store.ts';

const SESSION = '__Host-session';
const OAUTH = '__Host-oauth';
const DAYS_30 = 30 * 86_400;

export interface UserItem extends Item, Omit<User, 'ways'> {
  identities: { way: Way; id: string }[];
}
interface SessionItem extends Item {
  user: string;
}
interface ReposItem extends Item {
  repos: Repo[];
}
export interface Session {
  key: string;
  user: UserItem;
}

const hash = (text: string) => createHash('sha256').update(text).digest('base64url');
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function session(app: App, request: Request): Promise<Session | undefined> {
  const token = request.cookies[SESSION];
  if (!token || token.length > 100) return undefined;
  const key = `session#${hash(token)}`;
  const item = await app.table.get<SessionItem>(key, 'session');
  const user = item && (await app.table.get<UserItem>(`user#${item.user}`, 'user'));
  return user && { key, user };
}

async function start(app: App, user: UserItem) {
  const token = random();
  const key = `session#${hash(token)}`;
  await app.table.put({ pk: key, sk: 'session', user: user.id, ttl: now() + DAYS_30 });
  return { key, cookie: cookie(SESSION, token, DAYS_30) };
}

export const publicUser = (user: UserItem): User => ({ id: user.id, name: user.name, email: user.email, ways: [...new Set(user.identities.map((i) => i.way))], github: user.github });

interface Person {
  way: Way;
  /** what identifies them there */
  id: string;
  /** confirmed by Cognito, Google or GitHub */
  email: string;
  name?: string;
  github?: string;
}

/**
 * The account of a person who has just proved who they are. The same confirmed email address is the same account,
 * whichever way they come. With `signedIn`, the new way is added to that account.
 */
async function account(app: App, person: Person, signedIn?: UserItem): Promise<UserItem> {
  const email = person.email.trim().toLowerCase();
  const identity = `identity#${person.way}#${person.id}`;
  const known = await app.table.get<Item & { user: string }>(identity, 'identity');
  if (known && signedIn && known.user !== signedIn.id) throw new Problem(409, 'taken');
  let user = known && (await app.table.get<UserItem>(`user#${known.user}`, 'user'));
  if (!user && signedIn) user = signedIn;
  if (!user) {
    const by = await app.table.get<Item & { user: string }>(`email#${email}`, 'email');
    user = by && (await app.table.get<UserItem>(`user#${by.user}`, 'user'));
  }
  if (!user) {
    const id = random(12);
    // two first sign-ins at the same moment make one account
    if (!(await app.table.put({ pk: `email#${email}`, sk: 'email', user: id }, true))) {
      const by = await app.table.get<Item & { user: string }>(`email#${email}`, 'email');
      user = by && (await app.table.get<UserItem>(`user#${by.user}`, 'user'));
      if (!user) {
        // left over from an account that was not finished
        await app.table.put({ pk: `email#${email}`, sk: 'email', user: id });
      }
    }
    user ??= { pk: `user#${id}`, sk: 'user', id, email, name: person.name?.trim().slice(0, 80) || email.split('@')[0], identities: [], since: new Date().toISOString() };
  }
  const identities = user.identities.some((i) => i.way === person.way && i.id === person.id) ? user.identities : [...user.identities, { way: person.way, id: person.id }];
  const next: UserItem = { ...user, identities, github: person.github ?? user.github };
  if (!known || known.user !== next.id) await app.table.put({ pk: identity, sk: 'identity', user: next.id });
  await app.table.put(next);
  return next;
}

// ---- email and password

const emailIn = (data: Record<string, unknown>) => {
  const email = text(data, 'email', 254).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Problem(400, 'Please check the email address.');
  return email;
};
const passwordIn = (data: Record<string, unknown>) => text(data, 'password', 200);
const codeIn = (data: Record<string, unknown>) => text(data, 'code', 10).trim();

async function withPassword(app: App, email: string, password: string) {
  const id = await app.passwords.signIn(email, password);
  const user = await account(app, { way: 'password', id, email });
  return (await start(app, user)).cookie;
}

export const password: Record<string, (app: App, request: Request) => Promise<Reply>> = {
  async signup(app, request) {
    const data = body(request);
    const [email, secret] = [emailIn(data), passwordIn(data)];
    if (secret.length < 10) throw new Problem(400, 'Please use a password with at least 10 characters.');
    await limit(app, 'signUpFrom', request.ip);
    await limit(app, 'signUpAll');
    return json(await app.passwords.signUp(email, secret));
  },
  async confirm(app, request) {
    const data = body(request);
    const email = emailIn(data);
    await limit(app, 'codeFor', email);
    await app.passwords.confirm(email, codeIn(data));
    if (typeof data.password !== 'string') return json({ signedIn: false });
    return json({ signedIn: true }, 200, [await withPassword(app, email, passwordIn(data))]);
  },
  async resend(app, request) {
    const email = emailIn(body(request));
    await limit(app, 'emailFrom', request.ip);
    await limit(app, 'emailTo', email);
    await app.passwords.resend(email);
    return json({});
  },
  async signin(app, request) {
    const data = body(request);
    const email = emailIn(data);
    await limit(app, 'signInFrom', request.ip);
    await limit(app, 'signInAs', email);
    return json({}, 200, [await withPassword(app, email, passwordIn(data))]);
  },
  async forgot(app, request) {
    const email = emailIn(body(request));
    await limit(app, 'emailFrom', request.ip);
    await limit(app, 'emailTo', email);
    // the answer is the same whether or not there is an account
    await app.passwords.forgot(email).catch((e) => {
      if (!(e instanceof Problem) || e.status === 429) throw e;
    });
    return json({});
  },
  async reset(app, request) {
    const data = body(request);
    const [email, secret] = [emailIn(data), passwordIn(data)];
    if (secret.length < 10) throw new Problem(400, 'Please use a password with at least 10 characters.');
    await limit(app, 'codeFor', email);
    await app.passwords.reset(email, codeIn(data), secret);
    return json({ signedIn: true }, 200, [await withPassword(app, email, secret)]);
  },
  async signout(app, request) {
    const who = await session(app, request);
    if (who) await Promise.all([app.table.remove(who.key, 'session'), app.table.remove(who.key, 'repos')]);
    return json({}, 200, [cookie(SESSION, '', 0)]);
  },
};

export async function removeAccount(app: App, who: Session): Promise<Reply> {
  const { user } = who;
  await removeAllProjects(app, user.id);
  if (user.identities.some((i) => i.way === 'password')) await app.passwords.remove(user.email);
  for (const { way, id } of user.identities) await app.table.remove(`identity#${way}#${id}`, 'identity');
  await app.table.remove(`email#${user.email}`, 'email');
  await app.table.remove(who.key, 'repos');
  await app.table.remove(who.key, 'session');
  // last: without it, every other session of this person has ended too
  await app.table.remove(user.pk, 'user');
  return json({}, 200, [cookie(SESSION, '', 0)]);
}

// ---- Google and GitHub

interface Trip {
  state: string;
  verifier: string;
  next: string;
  /** the account that was signed in when it began */
  user?: string;
}

/** Only paths of this site. */
export const safeNext = (next: string | undefined) => (next && next.length < 300 && /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : '/projects');

const back = (app: App, way: string) => `${app.site}/auth/${way}/callback`;
const failed = (app: App, problem: string, next = '/projects') => redirect(`${app.site}/sign-in?problem=${problem}&next=${encodeURIComponent(next)}`, [cookie(OAUTH, '', 0)]);

export async function leave(app: App, request: Request, way: 'google' | 'github'): Promise<Reply> {
  const client = (await app.secrets())[way];
  if (!client) return failed(app, 'other');
  const trip: Trip = { state: random(), verifier: random(), next: safeNext(request.query.next), user: (await session(app, request))?.user.id };
  const query = new URLSearchParams({ client_id: client.clientId, redirect_uri: back(app, way), state: trip.state, code_challenge: hash(trip.verifier), code_challenge_method: 'S256' });
  if (way === 'google') {
    query.set('response_type', 'code');
    query.set('scope', 'openid email profile');
    query.set('prompt', 'select_account');
  }
  const to = way === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://github.com/login/oauth/authorize';
  return redirect(`${to}?${query}`, [cookie(OAUTH, Buffer.from(JSON.stringify(trip)).toString('base64url'), 600)]);
}

/** After repositories were chosen on GitHub: ask GitHub again which ones there are now. */
export const chosen = (app: App): Reply => redirect(`${app.site}/auth/github?next=/connect`);

export async function arrive(app: App, request: Request, way: 'google' | 'github'): Promise<Reply> {
  let trip: Trip;
  try {
    trip = JSON.parse(Buffer.from(request.cookies[OAUTH] ?? '', 'base64url').toString());
  } catch {
    return failed(app, 'expired');
  }
  const { state, code, error } = request.query;
  const next = safeNext(trip.next);
  if (typeof trip.state !== 'string' || !state || !same(state, trip.state)) return failed(app, 'expired');
  if (error || !code) return failed(app, 'cancelled', next);
  await limit(app, 'oauthFrom', request.ip).catch(() => undefined);
  const now_ = await session(app, request);
  // the account that began is still the one that is signed in
  if (trip.user && trip.user !== now_?.user.id) return failed(app, 'expired', next);
  try {
    const { person, token } = way === 'google' ? { person: await googlePerson(app, code, trip.verifier), token: undefined } : await githubPerson(app, code, trip.verifier);
    if (!person.email) return failed(app, 'email', next);
    const user = await account(app, person as Person, now_?.user);
    const cookies = [cookie(OAUTH, '', 0)];
    let key = now_?.key;
    if (!key) {
      const started = await start(app, user);
      key = started.key;
      cookies.push(started.cookie);
    }
    // the list is kept for an hour, the key to GitHub not at all
    if (token) await app.table.put({ pk: key, sk: 'repos', repos: await reposOf(app, token), ttl: now() + 3600 });
    return redirect(app.site + next, cookies);
  } catch (e) {
    if (e instanceof Problem && e.message === 'taken') return failed(app, 'taken', next);
    console.error('sign-in', way, (e as Error).message);
    return failed(app, 'other', next);
  }
}

async function swap(app: App, url: string, values: Record<string, string>) {
  const response = await app.fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString(), signal: AbortSignal.timeout(10_000) });
  const data = (await response.json()) as Record<string, string>;
  if (!response.ok || data.error) throw new Error(`no token: ${response.status} ${data.error ?? ''}`);
  return data;
}

async function googlePerson(app: App, code: string, verifier: string): Promise<Partial<Person>> {
  const { clientId, clientSecret } = (await app.secrets()).google!;
  const { id_token } = await swap(app, 'https://oauth2.googleapis.com/token', { grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: back(app, 'google'), code_verifier: verifier });
  // straight from Google over TLS, so only what it says has to be checked
  const claims = JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString());
  if (!/^(https:\/\/)?accounts\.google\.com$/.test(claims.iss) || claims.aud !== clientId || claims.exp < now()) throw new Error('the token is not for this site');
  return { way: 'google', id: String(claims.sub), email: claims.email_verified === true ? claims.email : undefined, name: claims.name };
}

async function githubPerson(app: App, code: string, verifier: string) {
  const { clientId, clientSecret } = (await app.secrets()).github!;
  const { access_token: token } = await swap(app, 'https://github.com/login/oauth/access_token', { code, client_id: clientId, client_secret: clientSecret, redirect_uri: back(app, 'github'), code_verifier: verifier });
  const [who, emails] = await Promise.all([ask<{ id: number; login: string; name: string | null }>(app, '/user', token), ask<{ email: string; primary: boolean; verified: boolean }[]>(app, '/user/emails', token)]);
  const person: Partial<Person> = { way: 'github', id: String(who.id), email: emails.find((e) => e.primary && e.verified)?.email, name: who.name ?? who.login, github: who.login };
  return { person, token };
}

export async function repoList(app: App, who: Session) {
  const item = await app.table.get<ReposItem>(who.key, 'repos');
  return item?.repos;
}
