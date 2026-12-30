import ELK, { type ElkExtendedEdge, type ElkNode } from 'elkjs/lib/elk-api.js';
import workerUrl from 'elkjs/lib/elk-worker.min.js?url';

/** What has to be placed: boxes, frames around them, and arrows between them. */
export interface Graph {
  boxes: { id: string; width: number; height: number; frame?: string }[];
  frames: { id: string; parent?: string; title: string }[];
  lines: { id: string; from: string; to: string; label: string }[];
}

export interface Placed {
  boxes: Map<string, { x: number; y: number; width: number; height: number }>;
  lines: Map<string, { points: { x: number; y: number }[]; label?: { x: number; y: number; width: number } }>;
}

export const LABEL_HEIGHT = 18;
export const labelWidth = (text: string) => Math.ceil(text.length * 6.1) + 12;

let elk: InstanceType<typeof ELK> | undefined;

/** Drawn from left to right or from top to bottom, whichever leaves the text larger in this window. */
export async function place(graph: Graph, width: number, height: number): Promise<Placed> {
  elk ??= new ELK({ workerUrl });
  if (graph.boxes.length > 250) return (await arrange(graph, false, width / height)).placed;
  const ways = await Promise.all([arrange(graph, false, width / height), arrange(graph, true, width / height)]);
  const zoom = (w: (typeof ways)[number]) => Math.min(width / w.width, height / w.height, 1);
  // reading from left to right is easier, so it wins when it is about as good
  return zoom(ways[1]) > zoom(ways[0]) * 1.12 ? ways[1].placed : ways[0].placed;
}

async function arrange(graph: Graph, down: boolean, shape: number) {
  const inside = new Map<string | undefined, ElkNode[]>();
  const put = (parent: string | undefined, node: ElkNode) => inside.set(parent, [...(inside.get(parent) ?? []), node]);
  for (const { id, width, height, frame } of graph.boxes) put(frame, { id, width, height });
  // frames without anything in them are left out by the caller
  const build = (id: string | undefined): ElkNode[] => [
    ...(inside.get(id) ?? []),
    ...graph.frames
      .filter((f) => f.parent === id)
      .map((f) => ({ id: f.id, children: build(f.id), layoutOptions: { 'elk.padding': '[top=44,left=22,bottom=22,right=22]', 'elk.nodeSize.constraints': 'MINIMUM_SIZE', 'elk.nodeSize.minimum': `(${Math.min(420, f.title.length * 7 + 60)},60)` } })),
  ];
  const edges: ElkExtendedEdge[] = graph.lines.map((l) => ({
    id: l.id,
    sources: [l.from],
    targets: [l.to],
    labels: l.label ? [{ id: `label ${l.id}`, text: l.label, width: labelWidth(l.label), height: LABEL_HEIGHT }] : [],
  }));
  const done: ElkNode = await elk!.layout(
    {
      id: 'root',
      children: build(undefined),
      edges,
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': down ? 'DOWN' : 'RIGHT',
        'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.json.edgeCoords': 'ROOT',
        'elk.aspectRatio': String(shape),
        'elk.spacing.nodeNode': down ? '26' : '24',
        'elk.spacing.edgeNode': '16',
        'elk.spacing.edgeEdge': '14',
        'elk.spacing.edgeLabel': '4',
        'elk.spacing.componentComponent': '36',
        'elk.layered.spacing.nodeNodeBetweenLayers': down ? '17' : '18',
        'elk.layered.spacing.edgeNodeBetweenLayers': '12',
        'elk.layered.spacing.edgeEdgeBetweenLayers': '10',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.cycleBreaking.strategy': 'GREEDY',
        'elk.layered.mergeEdges': 'false',
        'elk.edgeLabels.placement': 'CENTER',
        'elk.layered.thoroughness': graph.boxes.length > 150 ? '3' : '12',
      },
    },
  );
  const placed: Placed = { boxes: new Map(), lines: new Map() };
  const read = (node: ElkNode) => {
    for (const child of node.children ?? []) {
      placed.boxes.set(child.id, { x: child.x ?? 0, y: child.y ?? 0, width: child.width ?? 0, height: child.height ?? 0 });
      read(child);
    }
    for (const edge of node.edges ?? []) {
      const label = edge.labels?.[0];
      placed.lines.set(edge.id, {
        points: (edge.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]),
        label: label && { x: label.x ?? 0, y: label.y ?? 0, width: label.width ?? 0 },
      });
    }
  };
  read(done);
  return { placed, width: done.width ?? 1, height: done.height ?? 1 };
}

/** A line with rounded corners. */
export function path(points: { x: number; y: number }[], radius = 8) {
  if (points.length < 2) return '';
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const before = Math.hypot(b.x - a.x, b.y - a.y);
    const after = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, before / 2, after / 2);
    if (!r) continue;
    d += `L${b.x - ((b.x - a.x) / before) * r},${b.y - ((b.y - a.y) / before) * r}Q${b.x},${b.y} ${b.x + ((c.x - b.x) / after) * r},${b.y + ((c.y - b.y) / after) * r}`;
  }
  const last = points[points.length - 1];
  return `${d}L${last.x},${last.y}`;
}
