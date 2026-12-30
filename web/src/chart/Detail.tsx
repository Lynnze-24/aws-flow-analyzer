import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Flow, Place, SourceFile } from '../../../engine/src/index.ts';
import { setQuery } from '../lib/router.ts';
import { Icon } from './Icon.tsx';

const CodeEditor = lazy(() => import('../code/CodeEditor.tsx').then((m) => ({ default: m.CodeEditor })));

const ROLES = {
  service: 'Made by this code',
  existing: 'Looked up by this code. It is made somewhere else.',
  used: 'Not made by this code. The code gives permission to use it.',
  module: 'A module from somewhere else. What is inside is not part of this code.',
  outside: 'Outside this project',
};

/** One box, full screen: what it is and works with on the left, its code on the right. */
export function Detail({ flow, files, id, onClose }: { flow: Flow; files: SourceFile[]; id: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const node = flow.nodes.find((n) => n.id === id);
  const row = flow.resources.find((r) => r.address === id);
  const about = useMemo(() => {
    if (node) {
      const name = (other: string) => flow.nodes.find((n) => n.id === other)!;
      return {
        title: node.service,
        subtitle: node.name || node.kind,
        icon: node.icon,
        says: ROLES[node.role],
        parts: node.parts,
        into: flow.edges.filter((e) => e.to === id).map((e) => ({ label: e.label, to: name(e.from) })),
        out: flow.edges.filter((e) => e.from === id).map((e) => ({ label: e.label, to: name(e.to) })),
      };
    }
    if (!row) return undefined;
    const box = (r: typeof row) => ({ id: r.address, service: r.address, name: '', kind: r.type, icon: r.icon });
    const by = new Map(flow.resources.map((r) => [r.address, r]));
    return {
      title: row.address,
      subtitle: row.type,
      icon: row.icon,
      says: row.mode === 'data' ? ROLES.existing : row.mode === 'module' ? ROLES.module : ROLES.service,
      parts: [row as Place],
      into: flow.resources.filter((r) => r.refs.includes(id)).map((r) => ({ label: '', to: box(r) })),
      out: row.refs.flatMap((r) => (by.has(r) ? [{ label: '', to: box(by.get(r)!) }] : [])),
    };
  }, [flow, id, node, row]);
  const [part, setPart] = useState<Place>();
  const shown = about?.parts.find((p) => p.address === part?.address) ?? about?.parts[0];
  const marked = useMemo(() => shown && { from: shown.line, to: shown.endLine }, [shown]);
  const source = files.find((f) => f.path === shown?.file);

  useEffect(() => {
    if (about) dialog.current?.showModal();
  }, [about]);
  if (!about) return null;

  const others = (title: string, list: typeof about.into) =>
    list.length > 0 && (
      <section>
        <h3>{title}</h3>
        <ul className="others">
          {list.map(({ label, to }) => (
            <li key={to.id}>
              <button type="button" onClick={() => setQuery({ box: to.id }, true)}>
                <Icon icon={to.icon} service={to.service} size={24} />
                <span>
                  {to.service} {to.name && <b>{to.name}</b>}
                </span>
                {label && <em>{label}</em>}
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  return createPortal(
    <dialog ref={dialog} className="detail" onClose={onClose} aria-label={`${about.title} ${about.subtitle}`}>
      <header>
        <Icon icon={about.icon} service={node?.service ?? row?.service ?? ''} size={40} />
        <div>
          <h2>{about.title}</h2>
          {about.subtitle && <p>{about.subtitle}</p>}
        </div>
        <button type="button" className="quiet" onClick={() => dialog.current?.close()}>
          Back to the chart
        </button>
      </header>
      <div className="detail-sides">
        <div className="detail-about">
          <p className="says">
            {about.says}
            {node && node.count > 1 && ` ${node.count} of them.`}
          </p>
          {others('From', about.into)}
          {others('To', about.out)}
          {about.parts.length > 0 && (
            <section>
              <h3>{about.parts.length === 1 ? 'In the code' : `${about.parts.length} parts in the code`}</h3>
              <ul className="parts">
                {about.parts.map((p) => (
                  <li key={p.address}>
                    <button type="button" aria-pressed={p === shown} onClick={() => setPart(p)}>
                      <b>{p.address}</b>
                      <span>
                        {p.file}, line {p.line}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="detail-code">
          {source && shown ? (
            <>
              <p className="file-name">{source.path}</p>
              <Suspense fallback={<div className="code" />}>
                <CodeEditor file={source.path} text={source.text} marked={marked} />
              </Suspense>
            </>
          ) : (
            <p className="chart-empty">This code has no block for it{node?.role === 'used' ? ': it only appears in a permission.' : '.'}</p>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
