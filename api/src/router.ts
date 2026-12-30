import type { Me } from '../../shared/api.ts';
import type { App } from './app.ts';
import { arrive, chosen, leave, password, publicUser, removeAccount, repoList, session, type Session } from './auth.ts';
import { json, Problem, type Reply, type Request } from './http.ts';
import * as projects from './projects.ts';

export async function route(app: App, request: Request): Promise<Reply> {
  try {
    // only CloudFront knows this key, so what it says about the visitor can be trusted
    if (app.originKey && request.headers['x-origin-key'] !== app.originKey) throw new Problem(403, 'Please use the website.');
    return await answer(app, request);
  } catch (error) {
    if (error instanceof Problem) return json({ error: error.message, code: error.code }, error.status);
    console.error(request.method, request.path, error);
    return json({ error: 'Something went wrong on our side. Please try again.' }, 500);
  }
}

async function answer(app: App, request: Request): Promise<Reply> {
  const { method, path } = request;
  if (method === 'POST' && path === '/webhooks/github') return projects.webhook(app, request);

  if (method === 'GET') {
    const [, way, back] = /^\/auth\/(google|github)(\/callback)?$/.exec(path) ?? [];
    if (way) return back ? arrive(app, request, way as 'google' | 'github') : leave(app, request, way as 'google' | 'github');
    if (path === '/auth/github/chosen') return chosen(app);
  } else if (request.headers.origin !== app.site) {
    // another website can't act for someone who is signed in here
    throw new Problem(403, 'Please use the website.');
  }

  const step = method === 'POST' && /^\/auth\/(\w+)$/.exec(path)?.[1];
  if (step && Object.hasOwn(password, step)) return password[step](app, request);

  const who = await session(app, request);
  if (method === 'GET' && path === '/api/me') {
    const { google, github } = await app.secrets();
    return json({ user: who ? publicUser(who.user) : null, google: !!google, github: !!github } satisfies Me);
  }
  const [, id, wanted] = /^\/api\/projects\/([\w-]{1,40})(?:\/charts\/([\w-]{1,40}))?$/.exec(path) ?? [];
  if (method === 'GET' && id) return wanted ? projects.chart(app, who, id, wanted) : projects.page(app, who, id);

  if (!path.startsWith('/api/')) throw new Problem(404, 'There is nothing here.');
  if (!who) throw new Problem(401, 'Please sign in first.');
  return mine(app, who, request, id);
}

async function mine(app: App, who: Session, request: Request, id: string | undefined): Promise<Reply> {
  switch (`${request.method} ${id ? '/api/projects/:id' : request.path}`) {
    case 'DELETE /api/me':
      return removeAccount(app, who);
    case 'GET /api/projects':
      return projects.list(app, who);
    case 'POST /api/projects':
      return projects.create(app, who, request);
    case 'PUT /api/projects/:id':
      return projects.change(app, who, id!, request);
    case 'DELETE /api/projects/:id':
      return projects.remove(app, who, id!);
    case 'GET /api/repos': {
      const { github } = await app.secrets();
      if (!github) throw new Problem(503, 'GitHub is not set up yet.');
      return json({ repos: (await repoList(app, who)) ?? null, install: `https://github.com/apps/${github.slug}/installations/new` });
    }
    default:
      throw new Problem(404, 'There is nothing here.');
  }
}
