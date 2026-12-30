import { createHmac, createSign, timingSafeEqual } from 'node:crypto';
import type { App, GitHubApp } from './app.ts';
import type { Repo } from '../../shared/api.ts';

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    what: string,
  ) {
    super(`GitHub: ${status} for ${what}`);
  }
}

const headers = (token?: string) => ({ accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'aws-flow-analyzer', ...(token && { authorization: `Bearer ${token}` }) });

export async function ask<T>(app: App, path: string, token?: string, post?: unknown): Promise<T> {
  const response = await app.fetch(API + path, { method: post ? 'POST' : 'GET', headers: headers(token), body: post ? JSON.stringify(post) : undefined, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new GitHubError(response.status, path.replace(/\?.*/, ''));
  return response.json() as Promise<T>;
}

/** Whether a webhook really comes from GitHub. */
export function signed(raw: Buffer, signature: string | undefined, secret: string) {
  const right = Buffer.from(`sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
  const given = Buffer.from(signature ?? '');
  return given.length === right.length && timingSafeEqual(given, right);
}

/** Proves to GitHub that this is the app. Valid for nine minutes. */
export function appToken({ appId, privateKey }: GitHubApp, seconds = Math.floor(Date.now() / 1000)) {
  const part = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: String(appId) })}`;
  return `${text}.${createSign('RSA-SHA256').update(text).sign(privateKey, 'base64url')}`;
}

/** A key that can read this one repository for an hour. */
export async function repoToken(app: App, github: GitHubApp, installation: number, repo: number) {
  const { token } = await ask<{ token: string }>(app, `/app/installations/${installation}/access_tokens`, appToken(github), { repository_ids: [repo], permissions: { contents: 'read', metadata: 'read' } });
  return token;
}

/** The repositories that this person may read and has given the app access to. */
export async function reposOf(app: App, userToken: string): Promise<Repo[]> {
  const { installations } = await ask<{ installations: { id: number }[] }>(app, '/user/installations?per_page=100', userToken);
  const repos: Repo[] = [];
  for (const { id } of installations.slice(0, 20)) {
    for (let page = 1; page <= 5; page++) {
      const { repositories } = await ask<{ repositories: { id: number; full_name: string; private: boolean }[] }>(app, `/user/installations/${id}/repositories?per_page=100&page=${page}`, userToken);
      repos.push(...repositories.map((r) => ({ id: r.id, name: r.full_name, private: r.private, installation: id })));
      if (repositories.length < 100) break;
    }
  }
  return repos.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether a person may still read a private repository. */
export async function mayRead(app: App, token: string, repo: string, login: string) {
  try {
    const { permission } = await ask<{ permission: string }>(app, `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, token);
    return permission !== 'none';
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return false;
    throw error;
  }
}

export async function download(app: App, repo: string, sha: string, token?: string) {
  const response = await app.fetch(`${API}/repos/${repo}/tarball/${sha}`, { headers: headers(token), signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new GitHubError(response.status, `/repos/${repo}/tarball`);
  return response.body;
}

export interface Head {
  sha: string;
  message: string;
  author: string;
  branch: string;
}

/** The newest commit of the main branch. */
export async function head(app: App, repo: string, token?: string): Promise<Head | undefined> {
  const { default_branch: branch } = await ask<{ default_branch: string }>(app, `/repos/${repo}`, token);
  try {
    const { sha, commit } = await ask<{ sha: string; commit: { message: string; author?: { name: string } } }>(app, `/repos/${repo}/commits/${encodeURIComponent(branch)}`, token);
    return { sha, message: commit.message, author: commit.author?.name ?? '', branch };
  } catch (error) {
    // a repository without a commit
    if (error instanceof GitHubError && (error.status === 409 || error.status === 422 || error.status === 404)) return undefined;
    throw error;
  }
}
