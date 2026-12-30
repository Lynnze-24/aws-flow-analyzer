import { useState } from 'react';
import { LIMITS, type Project } from '../../../shared/api.ts';
import { ago, api, useAnswer } from '../lib/api.ts';
import { go, link } from '../lib/router.ts';

export function Projects() {
  const { value, error, reload } = useAnswer(api.projects, 'projects');
  const [problem, setProblem] = useState<string>();
  const change = (work: Promise<unknown>) => work.then(() => (setProblem(undefined), reload()), (e: Error) => setProblem(e.message));
  const rename = (p: Project) => {
    const name = prompt('New name', p.name)?.trim();
    if (name && name !== p.name) void change(api.save(p.id, { name }));
  };
  const remove = (p: Project) => {
    if (confirm(p.kind === 'github' ? `Delete ${p.name} and its charts? The repository on GitHub is not changed.` : `Delete ${p.name} and its code?`)) void change(api.remove(p.id));
  };
  return (
    <main className="narrow">
      <div className="title-row">
        <h1>Projects</h1>
        <p className="actions">
          <a className="button" {...link('/connect')}>
            Connect a repository
          </a>
          <a className="button second" {...link('/editor')}>
            Write Terraform
          </a>
        </p>
      </div>
      {(problem ?? error?.message) && <p className="message bad">{problem ?? error?.message}</p>}
      {value && !value.projects.length && <p className="hint">No projects yet. Connect a repository to get a chart with every push, or write code in the editor and save it.</p>}
      <ul className="list">
        {value?.projects.map((p) => (
          <li key={p.id}>
            <a {...link(`/p/${p.id}`)}>
              <b>{p.name}</b>
              <span>
                {p.kind === 'github' ? p.repo?.name : 'Written in the editor'} · {p.latest?.commit ? `${p.latest.commit.message} · ` : ''}
                {ago(p.latest?.at ?? p.updated)}
                {p.latest?.services !== undefined && ` · ${p.latest.services} services`}
              </span>
              {p.disconnected && <em className="bad">{p.disconnected}</em>}
            </a>
            <button type="button" className="quiet" onClick={() => rename(p)}>
              Rename
            </button>
            <button type="button" className="quiet" onClick={() => remove(p)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
      {value && value.projects.length >= LIMITS.projects && <p className="hint">You have {LIMITS.projects} projects, the most there can be. Delete one to make room.</p>}
    </main>
  );
}

/** Which repository to connect. GitHub tells which ones this person has given access to. */
export function Connect() {
  const { value, error } = useAnswer(api.repos, 'repos');
  const [state, setState] = useState<{ busy?: number; error?: string }>({});
  const [search, setSearch] = useState('');
  const connect = async (repo: number) => {
    setState({ busy: repo });
    try {
      go(`/p/${(await api.connect(repo)).project.id}`);
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };
  const repos = value?.repos?.filter((r) => r.name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <main className="narrow">
      <h1>Connect a repository</h1>
      <p>Every push to it makes a new flow chart. The app can read the repositories you choose, and can't change anything in them.</p>
      {(state.error ?? error?.message) && <p className="message bad">{state.error ?? error?.message}</p>}
      {value && !value.repos && (
        <p className="actions">
          <a className="button" href="/auth/github?next=/connect">
            Continue with GitHub
          </a>
        </p>
      )}
      {value?.repos && (
        <>
          <p className="actions">
            {value.repos.length > 0 && <input type="search" placeholder="Search" aria-label="Search repositories" value={search} onChange={(e) => setSearch(e.target.value)} />}
            <a className={value.repos.length ? 'button second' : 'button'} href={value.install}>
              {value.repos.length ? 'Give access to more' : 'Choose repositories on GitHub'}
            </a>
          </p>
          {!value.repos.length && <p className="hint">No repository has been chosen yet.</p>}
          <ul className="list">
            {repos?.map((r) => (
              <li key={r.id}>
                <span className="grow">
                  <b>{r.name}</b>
                  <span>{r.private ? 'Private' : 'Public'}</span>
                </span>
                <button type="button" className="button second" disabled={state.busy !== undefined} onClick={() => connect(r.id)}>
                  {state.busy === r.id ? 'Connecting…' : 'Connect'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
