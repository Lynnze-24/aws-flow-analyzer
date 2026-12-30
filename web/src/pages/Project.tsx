import { lazy, Suspense, useEffect, useState } from 'react';
import { SHOWCASE, type ChartData, type ChartInfo, type ProjectPage } from '../../../shared/api.ts';
import { ChartView } from '../chart/ChartView.tsx';
import { ago, api, useAnswer } from '../lib/api.ts';
import { setQuery, usePath } from '../lib/router.ts';

const CodeProject = lazy(() => import('./Editor.tsx').then((m) => ({ default: m.CodeProject })));

/** The newest chart that is ready, or the one asked for. */
export function useLatest(project: string, charts: ChartInfo[] | undefined, wanted?: string | null) {
  const info = wanted ? charts?.find((c) => c.id === wanted) : charts?.find((c) => c.state === 'ready');
  const id = info?.state === 'ready' ? info.id : undefined;
  const { value, error } = useAnswer<ChartData>(id ? () => api.chart(project, id) : undefined, `${project}/${id}`);
  return { info, chart: value, error };
}

const WAIT = 4_000;
const WATCH = 20_000;

export function Project({ id }: { id: string }) {
  const { query } = usePath();
  const page = useAnswer(() => api.project(id), id);
  const { info, chart, error } = useLatest(id, page.value?.charts, query.get('chart'));
  const { reload } = page;
  const waiting = page.value?.charts.some((c) => c.state === 'waiting');
  const github = page.value?.project.kind === 'github';

  // a push makes a new chart: look for it while the page is open
  useEffect(() => {
    if (!github) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && void reload(), waiting ? WAIT : WATCH);
    return () => clearInterval(timer);
  }, [github, waiting, reload]);
  useEffect(() => {
    if (page.value) document.title = `${page.value.project.name} · AWS Flow Analyzer`;
  }, [page.value]);

  if (page.error && !page.value) return <main className="narrow message-page">{page.error.message}</main>;
  if (!page.value) return <main className="full" />;
  const { project, charts } = page.value;
  if (project.kind === 'code')
    return (
      <main className="full">
        <Suspense>{chart ? <CodeProject key={id} page={page.value} files={chart.files} reload={reload} /> : <p className="chart-empty">{error?.message ?? 'Opening…'}</p>}</Suspense>
      </main>
    );

  return (
    <main className="full">
      <div className="page-bar">
        <h1>{project.name}</h1>
        {project.repo && (
          <a href={project.repo.url} target="_blank" rel="noreferrer">
            {project.repo.name}
          </a>
        )}
        {project.disconnected && <span className="message bad">{project.disconnected}</span>}
        {id === SHOWCASE && (
          <a className="button second end" href="https://aunghtetlinn.astrids.dev" target="_blank" rel="noreferrer">
            Try the assistant
          </a>
        )}
      </div>
      <div className="project">
        <nav className="pushes" aria-label="Charts, newest first">
          <ol>
            {charts.map((c) => (
              <li key={c.id}>
                <button type="button" aria-pressed={c.id === info?.id} onClick={() => setQuery({ chart: c === charts[0] ? undefined : c.id, box: undefined, folder: query.get('folder') ?? undefined })}>
                  <b>{c.commit?.message ?? 'Chart'}</b>
                  <span>
                    {ago(c.at)}
                    {c.commit && ` · ${c.commit.branch} · ${c.commit.sha.slice(0, 7)}`}
                  </span>
                  {c.state === 'waiting' && <em>Drawing…</em>}
                  {c.state === 'failed' && <em className="bad">No chart</em>}
                </button>
              </li>
            ))}
          </ol>
          {!charts.length && <p className="hint">The first chart is on its way.</p>}
        </nav>
        <Pushed info={info} chart={chart} error={error} charts={charts} page={page.value} />
      </div>
    </main>
  );
}

function Pushed({ info, chart, error, charts }: { info?: ChartInfo; chart?: ChartData; error?: Error; charts: ChartInfo[]; page: ProjectPage }) {
  const [last, setLast] = useState<ChartData>();
  useEffect(() => void (chart && setLast(chart)), [chart]);
  if (info?.state === 'failed') return <p className="chart-empty">{info.problem}</p>;
  if (error) return <p className="chart-empty">{error.message}</p>;
  const shown = chart ?? (info?.state === 'ready' ? last : undefined);
  if (!shown) return <p className="chart-empty">{!info && charts[0]?.state === 'failed' ? charts[0].problem : 'Drawing the chart…'}</p>;
  return (
    <section className="project-chart" aria-label="Flow chart">
      {shown.skipped ? <p className="message">{shown.skipped} files were left out: this repository has more Terraform code than one chart can hold.</p> : null}
      <ChartView flows={shown.flows} files={shown.files} empty="There is no Terraform code in this commit." />
    </section>
  );
}
