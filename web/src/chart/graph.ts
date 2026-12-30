import type { Flow, FlowFrame, FlowNode, ResourceRow } from '../../../engine/src/index.ts';
import type { Graph } from './layout.ts';

/**
 * Main: the services that do the work. Services: also the ones that watch, deploy and protect them. In both, one box is
 * a service with everything that belongs to it. Resources: one box for every block of code.
 */
export type View = 'main' | 'services' | 'resources';

export interface BoxData {
  id: string;
  title: string;
  subtitle: string;
  service: string;
  icon?: string;
  category: string;
  role: FlowNode['role'];
  count: number;
  note: string;
}

export interface Drawing {
  graph: Graph;
  boxes: Map<string, BoxData>;
  frames: Map<string, FlowFrame>;
  lines: Map<string, { kind: string }>;
}

const NOTES: Record<FlowNode['role'], string> = { service: '', existing: 'exists already', used: 'used', module: 'module', outside: '' };

const usedFrames = (flow: Flow, nodes: FlowNode[]) => {
  const wanted = new Set(nodes.map((n) => n.frame).filter((f) => f !== undefined));
  for (const f of [...flow.frames].reverse()) if (wanted.has(f.id) && f.parent) wanted.add(f.parent);
  return flow.frames.filter((f) => wanted.has(f.id));
};
export const frameTitle = (f: FlowFrame) => `${{ network: 'Network', subnet: 'Subnet', namespace: 'Namespace' }[f.kind]} ${f.name}`.trim();

/** The boxes of the main flow, when leaving out the others makes a difference. */
export function mainNodes(flow: Flow): FlowNode[] | undefined {
  const main = flow.nodes.filter((n) => !n.support);
  const edges = flow.edges.filter((e) => main.some((n) => n.id === e.from) && main.some((n) => n.id === e.to));
  // what is only there because of the others goes with them
  const shown = main.filter((n) => n.role !== 'outside' || edges.some((e) => e.from === n.id || e.to === n.id));
  return shown.length >= 3 && flow.nodes.length - shown.length >= 2 && edges.length >= 2 ? shown : undefined;
}

/** Wide enough for the name, so that it is rarely cut. */
const widthOf = (n: FlowNode) => Math.round(Math.min(250, Math.max(n.role === 'outside' ? 118 : 168, 74 + Math.max(n.service.length * 7.5, ((n.name || n.kind).length + (NOTES[n.role] ? NOTES[n.role].length + 1 : 0)) * 6.2) + (n.count > 1 ? 26 : 0))));

export function services(flow: Flow, nodes = flow.nodes): Drawing {
  const frames = usedFrames(flow, nodes);
  const shown = new Set(nodes.map((n) => n.id));
  const edges = flow.edges.filter((e) => shown.has(e.from) && shown.has(e.to));
  return {
    graph: {
      boxes: nodes.map((n) => ({ id: n.id, width: widthOf(n), height: n.role === 'outside' ? 48 : 58, frame: n.frame })),
      frames: frames.map((f) => ({ id: f.id, parent: f.parent, title: frameTitle(f) })),
      lines: edges.map((e) => ({ id: e.id, from: e.from, to: e.to, label: e.label })),
    },
    boxes: new Map(nodes.map((n) => [n.id, { id: n.id, title: n.service, subtitle: n.name || n.kind, service: n.service, icon: n.icon, category: n.category, role: n.role, count: n.count, note: NOTES[n.role] }])),
    frames: new Map(frames.map((f) => [f.id, f])),
    lines: new Map(edges.map((e) => [e.id, { kind: e.kind }])),
  };
}

/** Too many boxes make neither a readable chart nor a quick one. */
export const MOST_RESOURCES = 300;

export function resources(flow: Flow): Drawing {
  const rows = flow.resources.slice(0, MOST_RESOURCES);
  const known = new Set(rows.map((r) => r.address));
  const lines = rows.flatMap((r) => r.refs.filter((to) => known.has(to)).map((to) => ({ id: `${r.address} → ${to}`, from: r.address, to, label: '' })));
  const name = (r: ResourceRow) => (r.mode === 'module' ? r.address : r.address.replace(`${r.type}.`, '').replace(/^data\./, ''));
  return {
    graph: { boxes: rows.map((r) => ({ id: r.address, width: 232, height: 52 })), frames: [], lines },
    boxes: new Map(rows.map((r) => [r.address, { id: r.address, title: name(r), subtitle: r.type, service: r.service, icon: r.icon, category: r.category, role: r.mode === 'data' ? 'existing' : r.mode === 'module' ? 'module' : 'service', count: 1, note: r.mode === 'data' ? 'looked up' : '' }])),
    frames: new Map(),
    lines: new Map(lines.map((l) => [l.id, { kind: 'flow' }])),
  };
}
