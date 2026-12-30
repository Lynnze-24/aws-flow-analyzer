import { randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { isTerraform, type SourceFile } from '../../engine/src/index.ts';
import { LIMITS, SHOWCASE, type ChartData, type ChartInfo, type Project, type ProjectPage } from '../../shared/api.ts';
import type { App } from './app.ts';
import type { Session } from './auth.ts';
import { repoList } from './auth.ts';
import { head, repoToken, signed, type Head } from './github.ts';
import { body, json, packed, Problem, text, type Reply, type Request } from './http.ts';
import { count, limit } from './limits.ts';
import { now, type Item } from './store.ts';

export interface ProjectItem extends Item, Omit<Project, 'repo'> {
  owner: string;
  repo?: { id: number; name: string; private: boolean; installation?: number };
}
interface ChartItem extends Item, ChartInfo {}

const CODE = 'code';
export const chartKey = (project: string, chart: string) => `charts/${project}/${chart}.json.gz`;
/** Later charts sort after earlier ones. */
const chartId = () => `${Date.now().toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;

const show = ({ id, name, kind, repo, disconnected, updated, latest }: ProjectItem): Project => ({ id, name, kind, repo: repo && { name: repo.name, url: `https://github.com/${repo.name}`, private: repo.private }, disconnected, updated, latest });
const showChart = ({ pk: _, sk: __, ttl: ___, ...chart }: ChartItem): ChartInfo => chart as ChartInfo;

/** A project that this person may see. For everyone else it does not exist. */
async function open(app: App, id: string, who: Session | undefined, change = false) {
  const project = await app.table.get<ProjectItem>(`project#${id}`, 'project');
  const own = !!project && !!who && project.owner === who.user.id;
  if (!project || (!own && (change || id !== SHOWCASE))) throw new Problem(404, who || change ? 'This project does not exist, or it belongs to someone else.' : 'This project does not exist, or you have to sign in to see it.');
  return { project, own };
}

export async function list(app: App, who: Session): Promise<Reply> {
  const pointers = await app.table.list(`user#${who.user.id}`, 'project#');
  const projects = await Promise.all(pointers.map((p) => app.table.get<ProjectItem>(p.sk, 'project')));
  return json({ projects: projects.filter((p) => p !== undefined).map(show).sort((a, b) => (b.latest?.at ?? b.updated).localeCompare(a.latest?.at ?? a.updated)) });
}

export async function page(app: App, who: Session | undefined, id: string): Promise<Reply> {
  const { project, own } = await open(app, id, who);
  const charts = project.kind === 'code' ? [{ id: CODE, at: project.updated, state: 'ready' as const }] : (await app.table.list<ChartItem>(project.pk, 'chart#', true, LIMITS.charts)).map(showChart);
  return json({ project: show(project), charts, own } satisfies ProjectPage);
}

export async function chart(app: App, who: Session | undefined, id: string, wanted: string): Promise<Reply> {
  const { project } = await open(app, id, who);
  const data = await app.files.get(chartKey(project.id, wanted));
  if (!data) throw new Problem(404, 'This chart does not exist any more.');
  return packed(data);
}

function filesIn(data: unknown): SourceFile[] {
  if (!Array.isArray(data) || !data.length || data.length > LIMITS.files) throw new Problem(400, `A project has 1 to ${LIMITS.files} files.`);
  const files = data.map((f) => {
    if (typeof f?.path !== 'string' || typeof f.text !== 'string' || f.path.length > 200 || !(isTerraform(f.path) || /\.(tftpl|json)$/.test(f.path)) || /(^|\/)\.\.?(\/|$)|^\/|\\/.test(f.path)) throw new Problem(400, 'One of the files has a name that can not be used.');
    return { path: f.path, text: f.text };
  });
  if (new Set(files.map((f) => f.path)).size !== files.length) throw new Problem(400, 'Two files have the same name.');
  if (files.reduce((n, f) => n + Buffer.byteLength(f.text), 0) > LIMITS.bytes) throw new Problem(413, 'That is more code than one project can hold.');
  return files;
}
const pack = (data: ChartData) => gzipSync(JSON.stringify(data), { level: 6 });

export async function create(app: App, who: Session, request: Request): Promise<Reply> {
  const data = body(request);
  await limit(app, 'creates', who.user.id);
  if ((await app.table.list(`user#${who.user.id}`, 'project#')).length >= LIMITS.projects) throw new Problem(409, `You have ${LIMITS.projects} projects, the most there can be. Delete one to make room.`);
  const id = randomBytes(9).toString('base64url').replace(/^[-_]/, 'x');
  const base = { pk: `project#${id}`, sk: 'project', id, owner: who.user.id, updated: new Date().toISOString() };
  let project: ProjectItem;
  if (data.repo !== undefined) {
    const repo = (await repoList(app, who))?.find((r) => r.id === data.repo);
    if (!repo) throw new Problem(409, 'GitHub has to be asked again which repositories you have. Reload this page.');
    project = { ...base, name: repo.name.split('/')[1], kind: 'github', repo };
    await save(app, project);
    await app.table.put({ pk: `repo#${repo.id}`, sk: `project#${id}` });
    const { github } = await app.secrets();
    const newest = await head(app, repo.name, await repoToken(app, github!, repo.installation, repo.id));
    if (newest) await push(app, project, newest);
  } else {
    const files = filesIn(data.files);
    project = { ...base, name: text(data, 'name', LIMITS.name).trim(), kind: 'code' };
    await app.files.put(chartKey(id, CODE), pack({ files, flows: [] }));
    await save(app, project);
  }
  return json({ project: show(project) }, 201);
}

const save = async (app: App, project: ProjectItem) => {
  await app.table.put(project);
  await app.table.put({ pk: `user#${project.owner}`, sk: project.pk });
};

export async function change(app: App, who: Session, id: string, request: Request): Promise<Reply> {
  const { project } = await open(app, id, who, true);
  const data = body(request);
  await limit(app, 'saves', who.user.id);
  const values: Partial<ProjectItem> = {};
  if (data.name !== undefined) values.name = text(data, 'name', LIMITS.name).trim();
  if (data.files !== undefined) {
    if (project.kind !== 'code') throw new Problem(400, 'The code of this project comes from GitHub.');
    await app.files.put(chartKey(id, CODE), pack({ files: filesIn(data.files), flows: [] }));
    values.updated = new Date().toISOString();
  }
  if (Object.keys(values).length) await app.table.change(project.pk, 'project', values);
  return json({ project: show({ ...project, ...values }) });
}

async function erase(app: App, project: ProjectItem) {
  if (project.repo) await app.table.remove(`repo#${project.repo.id}`, project.pk);
  await app.files.remove(`charts/${project.id}/`);
  for (const c of await app.table.list(project.pk, 'chart#')) await app.table.remove(c.pk, c.sk);
  await app.table.remove(project.pk, 'project');
  await app.table.remove(`user#${project.owner}`, project.pk);
}

export async function remove(app: App, who: Session, id: string): Promise<Reply> {
  await erase(app, (await open(app, id, who, true)).project);
  return json({});
}

export async function removeAllProjects(app: App, user: string) {
  for (const { pk, sk } of await app.table.list(`user#${user}`, 'project#')) {
    const project = await app.table.get<ProjectItem>(sk, 'project');
    project ? await erase(app, project) : await app.table.remove(pk, sk);
  }
}

// ---- pushes

/** Adds a chart for a commit and has it drawn. */
export async function push(app: App, project: ProjectItem, commit: Head) {
  const repo = project.repo!;
  const item: ChartItem = {
    pk: project.pk,
    sk: '',
    id: chartId(),
    at: new Date().toISOString(),
    state: 'waiting',
    commit: { sha: commit.sha, message: commit.message.split('\n')[0].slice(0, 200), author: commit.author.slice(0, 100), branch: commit.branch.slice(0, 200), url: `https://github.com/${repo.name}/commit/${commit.sha}` },
  };
  item.sk = `chart#${item.id}`;
  await app.table.put(item);
  await app.draw({ project: project.id, chart: item.id, repo: { id: repo.id, name: repo.name, private: repo.private }, sha: commit.sha, installation: repo.installation });
  return item;
}

interface GitHubEvent {
  ref?: string;
  after?: string;
  deleted?: boolean;
  action?: string;
  head_commit?: { id: string; message: string; author?: { name?: string } } | null;
  repository?: { id: number; full_name: string; private: boolean; default_branch: string };
  installation?: { id: number };
  repositories?: { id: number }[];
  repositories_removed?: { id: number }[];
}

export const GONE = 'The app has no access to this repository any more. Connect it again to get new charts.';

/** GitHub calls this at every push. */
export async function webhook(app: App, request: Request): Promise<Reply> {
  const { github } = await app.secrets();
  if (!github || !signed(request.raw, request.headers['x-hub-signature-256'], github.webhookSecret)) throw new Problem(401, 'Not signed by GitHub.');
  const event = body(request) as GitHubEvent;
  const kind = request.headers['x-github-event'];

  const lost = kind === 'installation' && (event.action === 'deleted' || event.action === 'suspend') ? event.repositories : kind === 'installation_repositories' ? event.repositories_removed : undefined;
  for (const { id } of lost ?? []) for (const link of await app.table.list(`repo#${id}`, 'project#')) await app.table.change(link.sk, 'project', { disconnected: GONE });

  if (kind !== 'push' || !event.repository || !event.head_commit || event.deleted || !event.ref?.startsWith('refs/heads/')) return json({ charts: 0 }, 202);
  const { repository, head_commit: commit } = event;
  // the same event can come twice
  const once = `delivery#${(request.headers['x-github-delivery'] ?? commit.id + event.ref).slice(0, 200)}`;
  if (!(await app.table.put({ pk: once, sk: 'delivery', ttl: now() + 3 * 86_400 }, true))) return json({ charts: 0 }, 202);
  try {
    return json({ charts: await pushed(app, event, repository, commit) }, 202);
  } catch (error) {
    await app.table.remove(once, 'delivery');
    throw error;
  }
}

async function pushed(app: App, event: GitHubEvent, repository: NonNullable<GitHubEvent['repository']>, commit: NonNullable<GitHubEvent['head_commit']>) {
  const branch = event.ref!.slice('refs/heads/'.length);
  const newest: Head = { sha: commit.id, message: commit.message, author: commit.author?.name ?? '', branch };
  const projects = (await Promise.all((await app.table.list(`repo#${repository.id}`, 'project#', false, 100)).map((l) => app.table.get<ProjectItem>(l.sk, 'project')))).filter((p) => p !== undefined);
  if (repository.full_name.toLowerCase() === app.showcase.toLowerCase() && branch === repository.default_branch) projects.push(await showcase(app, { id: repository.id, name: repository.full_name, private: false, installation: event.installation?.id }));
  let charts = 0;
  for (const project of projects) {
    if (project.id !== SHOWCASE && (!(await count(app, 'pushes', project.id)) || !(await count(app, 'pushesAll')))) continue;
    // the repository may have a new name, or come back after it was disconnected
    const repo = { id: repository.id, name: repository.full_name, private: repository.private, installation: event.installation?.id ?? project.repo?.installation };
    await app.table.change(project.pk, 'project', { repo, disconnected: undefined });
    await push(app, { ...project, repo }, newest);
    charts++;
  }
  return charts;
}

/** The project on the front page. It belongs to nobody, and everyone may see it. */
export async function showcase(app: App, repo: NonNullable<ProjectItem['repo']>): Promise<ProjectItem> {
  const pk = `project#${SHOWCASE}`;
  const old = await app.table.get<ProjectItem>(pk, 'project');
  if (old) return old;
  const project: ProjectItem = { pk, sk: 'project', id: SHOWCASE, owner: '', name: 'Personal Assistant', kind: 'github', repo, updated: new Date().toISOString() };
  await app.table.put(project, true);
  return project;
}

export const unpack = (data: Uint8Array): ChartData => JSON.parse(gunzipSync(data).toString());
export { pack };
