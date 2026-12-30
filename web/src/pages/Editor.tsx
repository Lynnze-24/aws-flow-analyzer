import { useEffect, useRef, useState } from 'react';
import type { SourceFile } from '../../../engine/src/index.ts';
import type { ProjectPage } from '../../../shared/api.ts';
import { EXAMPLE } from '../code/example.ts';
import { Workbench } from '../code/Workbench.tsx';
import { api } from '../lib/api.ts';
import { NameForm } from '../lib/ask.tsx';
import { useMe } from '../lib/me.tsx';
import { go } from '../lib/router.ts';

const DRAFT = 'draft';
const draft = (): SourceFile[] => {
  try {
    const files = JSON.parse(localStorage.getItem(DRAFT) ?? '');
    if (Array.isArray(files) && files.length && files.every((f) => typeof f?.path === 'string' && typeof f.text === 'string')) return files;
  } catch {
    // none, or no storage in this browser
  }
  return EXAMPLE;
};
const keep = (files: SourceFile[] | undefined) => {
  try {
    files ? localStorage.setItem(DRAFT, JSON.stringify(files)) : localStorage.removeItem(DRAFT);
  } catch {
    // the code is still on the page
  }
};

/** The editor for everyone. What is written stays in this browser until it is saved as a project. */
export function Editor() {
  const { user } = useMe();
  const [files, setFiles] = useState(draft);
  const [state, setState] = useState<{ asking?: boolean; busy?: boolean; error?: string }>({});
  const change = (next: SourceFile[]) => (setFiles(next), keep(next));
  const save = async (name: string) => {
    setState({ busy: true });
    try {
      const { project } = await api.create(name, files);
      keep(undefined);
      go(`/p/${project.id}`);
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };
  return (
    <main className="full">
      <div className="page-bar">
        <h1>Editor</h1>
        <span className="hint">{user ? 'Not saved as a project yet' : 'Sign in to save it as a project'}</span>
        {state.error && <span className="message bad">{state.error}</span>}
        {state.asking ? (
          <NameForm label="Name of the project" onDone={save} onCancel={() => setState({})} />
        ) : (
          <button type="button" className="button" onClick={() => (user ? setState({ asking: true }) : go('/sign-in?next=/editor'))} disabled={state.busy}>
            Save as project
          </button>
        )}
      </div>
      <Workbench files={files} onChange={change} />
    </main>
  );
}

/** The editor for a saved project. */
export function CodeProject({ page, files: saved, reload }: { page: ProjectPage; files: SourceFile[]; reload: () => void }) {
  const [files, setFiles] = useState(saved);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const [kept, setKept] = useState(saved);
  const changed = files !== kept;
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => latest.current && e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, []);
  const save = async () => {
    setState({ busy: true });
    try {
      await api.save(page.project.id, { files });
      setKept(files);
      setState({});
      reload();
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };
  return (
    <>
      <div className="page-bar">
        <h1>{page.project.name}</h1>
        <span className="hint">{changed ? 'Changes not saved' : 'Saved'}</span>
        {state.error && <span className="message bad">{state.error}</span>}
        <button type="button" className="button" onClick={save} disabled={state.busy || !changed}>
          Save
        </button>
      </div>
      <Workbench files={files} onChange={setFiles} />
    </>
  );
}
