import { useMemo, useState } from 'react';
import type { SourceFile } from '../../../engine/src/index.ts';
import { ChartView } from '../chart/ChartView.tsx';
import { NameForm, Sure } from '../lib/ask.tsx';
import { useChart } from '../lib/draw.ts';
import { CodeEditor } from './CodeEditor.tsx';

const NAME = /^(?!.*\.\.)[\w][\w ./-]*\.(tf|tofu|tf\.json|tftpl|json)$/;

/** Code on the left, its flow chart on the right. */
export function Workbench({ files, onChange }: { files: SourceFile[]; onChange: (files: SourceFile[]) => void }) {
  const [open, setOpen] = useState(files[0]?.path ?? '');
  const file = files.find((f) => f.path === open) ?? files[0];
  const { chart, busy, error } = useChart(files);
  const problems = useMemo(() => [...new Map((chart?.flows ?? []).flatMap((f) => f.problems).map((p) => [`${p.file}:${p.line}:${p.message}`, p])).values()], [chart]);
  const here = useMemo(() => problems.filter((p) => p.file === file?.path), [problems, file?.path]);

  const [asking, setAsking] = useState<'add' | 'rename' | 'remove'>();
  const fullName = (name: string) => (/\.\w+$/.test(name) ? name : `${name}.tf`).replace(/^\/+/, '');
  const check = (name: string) => {
    const full = fullName(name);
    if (!NAME.test(full)) return 'Use a name that ends in .tf, such as network.tf or modules/api/main.tf.';
    if (files.some((f) => f.path === full && (asking === 'add' || f !== file))) return `${full} exists already.`;
  };
  const named = (name: string) => {
    const path = fullName(name);
    onChange(asking === 'add' ? [...files, { path, text: '' }] : files.map((f) => (f === file ? { ...f, path } : f)));
    setOpen(path);
    setAsking(undefined);
  };
  const remove = () => {
    const left = files.filter((f) => f !== file);
    onChange(left.length ? left : [{ path: 'main.tf', text: '' }]);
    setAsking(undefined);
  };

  return (
    <div className="workbench">
      <section className="workbench-code" aria-label="Terraform code">
        <div className="files">
          {files.map((f) => (
            <button key={f.path} type="button" aria-pressed={f === file} onClick={() => (setOpen(f.path), setAsking(undefined))} onDoubleClick={() => setAsking('rename')}>
              {f.path}
              {problems.some((p) => p.file === f.path) && <i className="has-problem" title="Has a mistake" />}
            </button>
          ))}
          <button type="button" className="add" onClick={() => setAsking('add')} title="New file" aria-label="New file">
            +
          </button>
          <span className="files-end">
            <button type="button" onClick={() => setAsking('rename')}>
              Rename
            </button>
            <button type="button" onClick={() => (file?.text.trim() ? setAsking('remove') : remove())}>
              Delete
            </button>
          </span>
        </div>
        {asking && file && asking !== 'remove' && <NameForm key={asking} label="Name of the file" value={asking === 'rename' ? file.path : ''} button={asking === 'add' ? 'Add' : 'Rename'} check={check} onDone={named} onCancel={() => setAsking(undefined)} />}
        {asking === 'remove' && file && <Sure question={`Delete ${file.path}?`} onYes={remove} onNo={() => setAsking(undefined)} />}
        {file && <CodeEditor file={file.path} text={file.text} problems={here} onChange={(text) => onChange(files.map((f) => (f.path === file.path ? { ...f, text } : f)))} />}
        {problems.length > 0 && (
          <ul className="problems" aria-label="Mistakes in the code">
            {problems.slice(0, 4).map((p) => (
              <li key={`${p.file}:${p.line}:${p.message}`}>
                <button type="button" onClick={() => setOpen(p.file)}>
                  {p.file}, line {p.line}
                </button>{' '}
                {p.message}
              </li>
            ))}
            {problems.length > 4 && <li>and {problems.length - 4} more</li>}
          </ul>
        )}
      </section>
      <section className={`workbench-chart${busy ? ' busy' : ''}`} aria-label="Flow chart">
        {error && <p className="message bad">{error}</p>}
        {chart ? <ChartView flows={chart.flows} files={files} empty="Write or paste Terraform code on the left. Its flow chart appears here." /> : <p className="chart-empty">{error ? '' : 'Drawing…'}</p>}
      </section>
    </div>
  );
}
