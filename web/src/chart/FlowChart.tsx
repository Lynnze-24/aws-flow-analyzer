import { BaseEdge, Controls, EdgeLabelRenderer, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowFrame } from '../../../engine/src/index.ts';
import type { BoxData, Drawing } from './graph.ts';
import { frameTitle } from './graph.ts';
import { Icon } from './Icon.tsx';
import { LABEL_HEIGHT, path, place, type Placed } from './layout.ts';

type Box = Node<{ box: BoxData; faded: boolean; onOpen: (id: string) => void }, 'box'>;
type Frame = Node<{ frame: FlowFrame }, 'frame'>;
type Line = Edge<{ d: string; label?: { x: number; y: number; width: number }; text: string; kind: string; look: '' | 'faded' | 'lit' }, 'line'>;

const Ends = () => (
  <>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </>
);

const BoxView = memo(({ data: { box, faded, onOpen } }: NodeProps<Box>) => (
  <button type="button" className={`box ${box.role} c-${box.category}${faded ? ' faded' : ''}`} onClick={() => onOpen(box.id)} title={[box.title, box.subtitle].filter(Boolean).join(' · ')}>
    <Icon icon={box.icon} service={box.service} size={box.role === 'outside' ? 26 : 36} />
    <span className="words">
      <span className="title">{box.title}</span>
      {(box.subtitle || box.note) && (
        <span className="subtitle">
          {box.note && <em>{box.note}</em>}
          {box.subtitle}
        </span>
      )}
    </span>
    {box.count > 1 && <span className="count">×{box.count}</span>}
    <Ends />
  </button>
));

const FrameView = memo(({ data: { frame } }: NodeProps<Frame>) => (
  <div className={`frame ${frame.kind}`}>
    <span className="frame-title">{frameTitle(frame)}</span>
    {frame.gateways.length > 0 && <span className="gateways">{frame.gateways.join(', ')}</span>}
    <Ends />
  </div>
));

const LineView = memo(({ id, data, markerEnd }: EdgeProps<Line>) => {
  if (!data) return null;
  const { label, text, look, kind } = data;
  return (
    <>
      <BaseEdge id={id} path={data.d} markerEnd={markerEnd} className={`line ${kind} ${look}`} interactionWidth={0} />
      {label && text && (
        <EdgeLabelRenderer>
          <span className={`line-label ${look}`} style={{ transform: `translate(${label.x}px,${label.y}px)`, width: label.width, height: LABEL_HEIGHT }}>
            {text}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const nodeTypes = { box: BoxView, frame: FrameView };
const edgeTypes = { line: LineView };
const FIT = { padding: '24px' as const, maxZoom: 1.1, minZoom: 0.25 };

function Chart({ drawing, onOpen, still }: Props) {
  const [placed, setPlaced] = useState<{ drawing: Drawing; at: Placed }>();
  const [failed, setFailed] = useState(false);
  const [near, setNear] = useState<string>();
  const frame = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();
  const open = useRef(onOpen);
  open.current = onOpen;

  useEffect(() => {
    let old = false;
    const { clientWidth: width = 1200, clientHeight: height = 700 } = frame.current ?? {};
    place(drawing.graph, width, Math.max(height, 200)).then(
      (at) => old || (setPlaced({ drawing, at }), setFailed(false)),
      () => old || setFailed(true),
    );
    return () => void (old = true);
  }, [drawing]);

  // the whole chart is shown when it is new, and again when the window changes its size
  useEffect(() => {
    if (!placed || !frame.current) return;
    const fit = () => void flow.fitView(FIT);
    const later = requestAnimationFrame(fit);
    const watch = new ResizeObserver(fit);
    watch.observe(frame.current);
    return () => (cancelAnimationFrame(later), watch.disconnect());
  }, [placed, flow]);

  const { nodes, edges } = useMemo(() => {
    if (!placed) return { nodes: [], edges: [] };
    const { graph, boxes, frames, lines } = placed.drawing;
    const beside = near ? new Set([near, ...graph.lines.flatMap((l) => (l.from === near ? [l.to] : l.to === near ? [l.from] : []))]) : undefined;
    const spot = (id: string) => placed.at.boxes.get(id) ?? { x: 0, y: 0, width: 200, height: 60 };
    const order = (id: string | undefined): number => (id === undefined ? 0 : 1 + order(frames.get(id)?.parent));
    const nodes: (Box | Frame)[] = [
      ...[...frames.values()]
        .sort((a, b) => order(a.id) - order(b.id))
        .map((f): Frame => {
          const { x, y, width, height } = spot(f.id);
          return { id: f.id, type: 'frame', position: { x, y }, width, height, parentId: f.parent, data: { frame: f }, selectable: false, focusable: false, zIndex: -1 };
        }),
      ...graph.boxes.map((b): Box => {
        const { x, y, width, height } = spot(b.id);
        return { id: b.id, type: 'box', position: { x, y }, width, height, parentId: b.frame, data: { box: boxes.get(b.id)!, faded: !!beside && !beside.has(b.id), onOpen: (id) => open.current?.(id) }, focusable: false };
      }),
    ];
    const edges = graph.lines.flatMap((l): Line[] => {
      const at = placed.at.lines.get(l.id);
      if (!at?.points.length) return [];
      const look = near ? (l.from === near || l.to === near ? 'lit' : 'faded') : '';
      return [{ id: l.id, type: 'line', source: l.from, target: l.to, focusable: false, markerEnd: look === 'lit' ? 'arrow-lit' : 'arrow', data: { d: path(at.points), label: at.label, text: l.label, kind: lines.get(l.id)?.kind ?? 'flow', look } }];
    });
    return { nodes, edges };
  }, [placed, near]);

  return (
    <div className="flow" ref={frame}>
      <svg width="0" height="0" aria-hidden="true">
        <defs>
          {['arrow', 'arrow-lit'].map((id) => (
            <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
              <path className={id} d="M0 1 9 5 0 9z" />
            </marker>
          ))}
        </defs>
      </svg>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        minZoom={0.1}
        maxZoom={2}
        zoomOnScroll={!still}
        preventScrolling={!still}
        zoomOnDoubleClick={false}
        onlyRenderVisibleElements={nodes.length > 200}
        onNodeMouseEnter={(_, n) => n.type === 'box' && setNear(n.id)}
        onNodeMouseLeave={() => setNear(undefined)}
      >
        <Controls showInteractive={false} fitViewOptions={FIT} position="bottom-right" />
      </ReactFlow>
      {!placed && !failed && <p className="flow-note">Drawing…</p>}
      {failed && <p className="flow-note">This chart is too large to draw. Every resource in it is in the list.</p>}
    </div>
  );
}

interface Props {
  drawing: Drawing;
  onOpen?: (id: string) => void;
  /** in a page that scrolls: the wheel scrolls the page, not the chart */
  still?: boolean;
}

export const FlowChart = (props: Props) => (
  <ReactFlowProvider>
    <Chart {...props} />
  </ReactFlowProvider>
);
