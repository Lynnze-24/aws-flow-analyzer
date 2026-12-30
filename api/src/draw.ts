/* Draws one push: gets the Terraform files of the commit, makes the flow charts, and stores them. */
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { extract } from 'tar-stream';
import { chart as makeChart, isTerraform, type Catalog, type Chart, type SourceFile } from '../../engine/src/index.ts';
import { LIMITS, SHOWCASE } from '../../shared/api.ts';
import type { App, Job } from './app.ts';
import { download, GitHubError, head, mayRead, repoToken } from './github.ts';
import { chartKey, GONE, pack, push, showcase, type ProjectItem } from './projects.ts';
import type { Item } from './store.ts';

const MOST_DOWNLOAD = 400_000_000;
/** What one answer of the API can carry, compressed. */
const MOST_STORED = 4_200_000;

/** Values and state never leave GitHub: they can hold passwords. */
const wanted = (path: string) => (isTerraform(path) || /\.(tftpl|tpl)$/.test(path)) && !/(^|\/)(\.terraform|node_modules|\.git)\//.test(path);

/** Takes the Terraform files out of the archive as it comes in, without keeping the rest. */
export async function unpackArchive(archive: ReadableStream<Uint8Array> | Readable): Promise<{ files: SourceFile[]; skipped: number }> {
  const files: SourceFile[] = [];
  let [skipped, bytes, seen] = [0, 0, 0];
  const tar = extract();
  tar.on('entry', (entry, stream, next) => {
    // the archive has one folder around everything: <owner>-<name>-<commit>/
    const path = entry.name.slice(entry.name.indexOf('/') + 1);
    const take = entry.type === 'file' && wanted(path);
    const fits = files.length < LIMITS.files && bytes + (entry.size ?? 0) <= LIMITS.bytes;
    if (take && !fits) skipped++;
    const parts: Buffer[] = [];
    if (take && fits) stream.on('data', (part) => void parts.push(part as Buffer));
    stream.on('end', () => {
      if (take && fits) {
        const data = Buffer.concat(parts);
        bytes += data.length;
        files.push({ path, text: data.toString('utf8') });
      }
      next();
    });
    stream.on('error', next);
    stream.resume();
  });
  const source = archive instanceof Readable ? archive : Readable.fromWeb(archive as Parameters<typeof Readable.fromWeb>[0]);
  await pipeline(
    source,
    async function* (data: AsyncIterable<Buffer>) {
      for await (const part of data) {
        seen += part.length;
        if (seen > MOST_DOWNLOAD) throw new TooLarge();
        yield part;
      }
    },
    createGunzip(),
    tar,
  );
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), skipped };
}

class TooLarge extends Error {}

/** `last` says that it will not be tried again, so the page has to say what happened. */
export async function drawJob(app: App, catalog: Catalog, job: Job, last: boolean): Promise<void> {
  const [pk, sk] = [`project#${job.project}`, `chart#${job.chart}`];
  const project = await app.table.get<ProjectItem>(pk, 'project');
  if (!project || !(await app.table.get(pk, sk))) return; // deleted in the meantime
  const finish = async (values: Record<string, unknown>) => {
    if (!(await app.table.change(pk, sk, values))) return false;
    const info = await app.table.get<Item & { at: string }>(pk, sk);
    const { pk: _, sk: __, ...latest } = info!;
    const now = await app.table.get<ProjectItem>(pk, 'project');
    // two pushes can be ready in the other order
    if (now && (!now.latest || now.latest.id <= job.chart)) await app.table.change(pk, 'project', { latest });
    return true;
  };
  const fail = async (problem: string) => void (await finish({ state: 'failed', problem }));
  try {
    const { github } = await app.secrets();
    const token = github && job.installation ? await repoToken(app, github, job.installation, job.repo.id) : undefined;
    if (job.repo.private && project.owner) {
      const owner = await app.table.get<Item & { github?: string }>(`user#${project.owner}`, 'user');
      if (!owner?.github || !token || !(await mayRead(app, token, job.repo.name, owner.github))) {
        const problem = 'Your GitHub account can not read this repository any more.';
        await app.table.change(pk, 'project', { disconnected: problem });
        return await fail(problem);
      }
    }
    const { files, skipped } = await unpackArchive(await download(app, job.repo.name, job.sha, token));
    let made: Chart;
    try {
      made = await makeChart(files, catalog);
    } catch (error) {
      console.error('engine', job.project, job.chart, error);
      return await fail('This code could not be drawn. The mistake is in this app, not in your code.');
    }
    const data = pack({ files, flows: made.flows, skipped: skipped || undefined });
    if (data.length > MOST_STORED) return await fail('This repository has more Terraform code than one chart can hold.');
    await app.files.put(chartKey(job.project, job.chart), data);
    // deleted while it was drawn: leave nothing behind
    if (!(await app.table.get(pk, 'project'))) return await app.files.remove(`charts/${job.project}/`);
    const count = (what: (f: Chart['flows'][number]) => number) => made.flows.reduce((n, f) => n + what(f), 0);
    const there = await finish({ state: 'ready', services: new Set(made.flows.flatMap((f) => f.nodes.filter((n) => n.role !== 'outside').map((n) => n.service))).size, resources: count((f) => f.resources.filter((r) => r.mode === 'managed').length) });
    // newer charts took its place while it was drawn
    if (!there) await app.files.remove(chartKey(job.project, job.chart));
    await tidy(app, job.project);
  } catch (error) {
    console.error('draw', job.project, job.chart, (error as Error).message);
    if (error instanceof TooLarge) return fail('This repository is too large to read.');
    const gone = error instanceof GitHubError && (error.status === 404 || error.status === 401 || error.status === 403 || error.status === 451);
    if (!gone && !last) throw error; // the queue brings it back
    if (gone && project.id !== SHOWCASE) await app.table.change(pk, 'project', { disconnected: GONE });
    await fail(gone ? GONE : 'GitHub did not send the code. The next push makes a new chart.');
  }
}

/** Keeps the newest charts only. */
async function tidy(app: App, id: string) {
  const charts = await app.table.list(`project#${id}`, 'chart#', true);
  for (const { pk, sk } of charts.slice(LIMITS.charts)) {
    await app.files.remove(chartKey(id, sk.slice('chart#'.length)));
    await app.table.remove(pk, sk);
  }
}

/** Run after every deployment, so that the front page always has a chart, drawn by the newest version of the engine. */
export async function drawShowcase(app: App) {
  const old = await app.table.get<ProjectItem>(`project#${SHOWCASE}`, 'project');
  const { github } = await app.secrets();
  const token = github && old?.repo?.installation ? await repoToken(app, github, old.repo.installation, old.repo.id).catch(() => undefined) : undefined;
  const response = await app.fetch(`https://api.github.com/repos/${app.showcase}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'aws-flow-analyzer', ...(token && { authorization: `Bearer ${token}` }) } });
  if (!response.ok) throw new GitHubError(response.status, 'the showcase repository');
  const { id, full_name: name } = (await response.json()) as { id: number; full_name: string };
  const newest = await head(app, name, token);
  if (!newest) return;
  const project = await showcase(app, { id, name, private: false });
  const same = (await app.table.list<Item & { id: string; commit?: { sha: string } }>(project.pk, 'chart#', true, 1)).find((c) => c.commit?.sha === newest.sha);
  if (same) return app.draw({ project: project.id, chart: same.id, repo: project.repo!, sha: newest.sha, installation: project.repo?.installation });
  await push(app, project, newest);
}
