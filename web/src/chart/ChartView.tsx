import { lazy, Suspense, useMemo, useState } from 'react';
import type { Flow, SourceFile } from '../../../engine/src/index.ts';
import { setQuery, usePath } from '../lib/router.ts';
import { Detail } from './Detail.tsx';
import { mainNodes, MOST_RESOURCES, resources, services, type View } from './graph.ts';

const FlowChart = lazy(() => import('./FlowChart.tsx').then((m) => ({ default: m.FlowChart })));

export const folderName = (root: string) => root || 'main folder';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

interface Props {
  flows: Flow[];
  files: SourceFile[];
  /** opens the lines in the editor next to the chart instead of the full-screen view */
  still?: boolean;
  empty?: string;
}

/** The flow chart with everything around it: which folder, which view, and the details of a box. */
export function ChartView({ flows, files, still, empty = 'No services yet.' }: Props) {
  const { query } = usePath();
  const [wanted, setView] = useState<View>('main');
  const root = query.get('folder');
  const flow = flows.find((f) => f.root === root) ?? flows[0];
  const main = useMemo(() => flow && mainNodes(flow), [flow]);
  const view = wanted === 'main' && !main ? 'services' : wanted;
  const drawing = useMemo(() => flow && (view === 'resources' ? resources(flow) : services(flow, view === 'main' ? main : undefined)), [flow, view, main]);
  const open = query.get('box');
  if (!flow || !drawing) return <p className="chart-empty">{empty}</p>;
  const made = flow.resources.filter((r) => r.mode === 'managed').length;
  const kinds = (nodes: Flow['nodes']) => new Set(nodes.filter((n) => n.role !== 'outside').map((n) => n.service)).size;
  const tab = (to: View, text: string) => (
    <button type="button" aria-pressed={view === to} onClick={() => setView(to)}>
      {text}
    </button>
  );
  return (
    <div className="chart">
      <div className="chart-bar">
        {flows.length > 1 &&
          (flows.length > 6 ? (
            <select aria-label="Folder" value={flow.root} onChange={(e) => setQuery({ folder: e.target.value, box: undefined }, true)}>
              {flows.map((f) => (
                <option key={f.root} value={f.root}>
                  {folderName(f.root)}
                </option>
              ))}
            </select>
          ) : (
            <div className="tabs" role="group" aria-label="Folder">
              {flows.map((f) => (
                <button key={f.root} type="button" aria-pressed={f === flow} onClick={() => setQuery({ folder: f.root, box: undefined }, true)}>
                  {folderName(f.root)}
                </button>
              ))}
            </div>
          ))}
        <div className="tabs" role="group" aria-label="View">
          {main && tab('main', 'Main flow')}
          {tab('services', main ? 'All services' : 'Services')}
          {tab('resources', 'Every resource')}
        </div>
        <span className="chart-count">
          {view === 'main' && `Without what watches, deploys and protects it`}
          {view === 'services' && plural(kinds(flow.nodes), 'service')}
          {view === 'resources' && plural(made, 'resource')}
          {view === 'resources' && flow.resources.length > MOST_RESOURCES && `, the first ${MOST_RESOURCES} drawn`}
        </span>
        <span className="legend">
          <i /> made by this code <i className="dashed" /> used, but made elsewhere
        </span>
      </div>
      {drawing.graph.boxes.length ? (
        <Suspense fallback={<div className="flow" />}>
          <FlowChart drawing={drawing} still={still} onOpen={(id) => setQuery({ box: id, folder: flows.length > 1 ? flow.root : undefined })} />
        </Suspense>
      ) : (
        <p className="chart-empty">{empty}</p>
      )}
      {open && <Detail flow={flow} files={files} id={open} onClose={() => setQuery({ box: undefined }, true)} />}
    </div>
  );
}
