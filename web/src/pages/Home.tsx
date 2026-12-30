import { SHOWCASE } from '../../../shared/api.ts';
import { ChartView } from '../chart/ChartView.tsx';
import { ago, api, useAnswer } from '../lib/api.ts';
import { useMe } from '../lib/me.tsx';
import { link } from '../lib/router.ts';
import { useLatest } from './Project.tsx';

export function Home() {
  const { user } = useMe();
  const page = useAnswer(() => api.project(SHOWCASE), SHOWCASE);
  const { info, chart, error } = useLatest(SHOWCASE, page.value?.charts);
  const commit = info?.commit;
  return (
    <main className="home">
      <section className="hero">
        <h1>See the flow of your Terraform</h1>
        <p>Write Terraform code, or connect a GitHub repository. You get a chart of every service and how they work together, and a new one with every push.</p>
        <p className="actions">
          <a className="button" {...link('/editor')}>
            Write Terraform
          </a>
          <a className="button second" {...link(user ? '/connect' : '/sign-in?next=/connect')}>
            Connect a repository
          </a>
        </p>
      </section>
      <section className="showcase" aria-labelledby="showcase">
        <header>
          <div>
            <h2 id="showcase">Personal Assistant</h2>
            <p>The chat and voice assistant on my portfolio, drawn from its Terraform code on GitHub. Every push updates this chart.</p>
          </div>
          <p className="actions">
            <a className="button second" href="https://aunghtetlinn.astrids.dev" target="_blank" rel="noreferrer">
              Try the assistant
            </a>
            <a className="button second" href="https://github.com/Lynnze-24/aung-assistant" target="_blank" rel="noreferrer">
              Code on GitHub
            </a>
            <a className="button second" {...link(`/p/${SHOWCASE}`)}>
              All its charts
            </a>
          </p>
        </header>
        <div className="showcase-chart">{chart ? <ChartView flows={chart.flows} files={chart.files} still /> : <p className="chart-empty">{(error ?? page.error)?.message ?? 'Drawing…'}</p>}</div>
        {commit && (
          <p className="commit-line">
            {commit.message} · {ago(info.at)} ·{' '}
            <a href={commit.url} target="_blank" rel="noreferrer">
              {commit.sha.slice(0, 7)}
            </a>
          </p>
        )}
      </section>
      <section className="facts">
        <div>
          <h2>Every AWS service in Terraform</h2>
          <p>All 1,775 resource types of the AWS provider are known, with their official icons. So are the 38,000 of 426 other providers, such as Azure, Google Cloud, Kubernetes and Cloudflare.</p>
        </div>
        <div>
          <h2>Your code is only read</h2>
          <p>Terraform is never run on it, and nothing needs access to your cloud account. What you write in the editor stays in your browser until you save it.</p>
        </div>
        <div>
          <h2>Permissions count too</h2>
          <p>A policy that lets a function write to a table is an arrow from the function to the table. Click any box to see its code and what it works with.</p>
        </div>
      </section>
    </main>
  );
}
