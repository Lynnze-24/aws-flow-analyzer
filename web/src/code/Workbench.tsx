import { useMemo, useState } from 'react';
import type { SourceFile } from '../../../engine/src/index.ts';
import { ChartView } from '../chart/ChartView.tsx';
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

  const askName = (question: string, old = '') => {
    const name = prompt(question, old)?.trim().replace(/^\/+/, '');
    if (!name || name === old) return undefined;
    const full = /\.\w+$/.test(name) ? name : `${name}.tf`;
    if (!NAME.test(full)) return void alert('Use a name that ends in .tf, such as network.tf or modules/api/main.tf.');
    if (files.some((f) => f.path === full)) return void alert(`${full} exists already.`);
    return full;
  };
  const add = () => {
    const path = askName('Name of the new file');
    if (path) onChange([...files, { path, text: '' }]), setOpen(path);
  };
  const rename = () => {
    const path = file && askName('New name', file.path);
    if (path) onChange(files.map((f) => (f === file ? { ...f, path } : f))), setOpen(path);
  };
  const remove = () => {
    if (!file || (file.text.trim() && !confirm(`Delete ${file.path}?`))) return;
    const left = files.filter((f) => f !== file);
    onChange(left.length ? left : [{ path: 'main.tf', text: '' }]);
  };

  return (
    <div className="workbench">
      <section className="workbench-code" aria-label="Terraform code">
        <div className="files">
          {files.map((f) => (
            <button key={f.path} type="button" aria-pressed={f === file} onClick={() => setOpen(f.path)} onDoubleClick={rename}>
              {f.path}
              {problems.some((p) => p.file === f.path) && <i className="has-problem" title="Has a mistake" />}
            </button>
          ))}
          <button type="button" className="add" onClick={add} title="New file" aria-label="New file">
            +
          </button>
          <span className="files-end">
            <button type="button" onClick={rename}>
              Rename
            </button>
            <button type="button" onClick={remove}>
              Delete
            </button>
          </span>
        </div>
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
