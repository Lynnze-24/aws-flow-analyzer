import type { Catalog } from './catalog.ts';
import { isTerraform, Project, type SourceFile } from './eval.ts';
import { analyze, type Flow } from './flow.ts';

export * from './catalog.ts';
export { isTerraform, type SourceFile } from './eval.ts';
export type * from './flow.ts';
export type { Problem } from './hcl.ts';

/** What one version of a project looks like: one flow for every folder that Terraform is run in. */
export interface Chart {
  flows: Flow[];
}

/** Makes the flow charts of a set of Terraform files. It only reads them: nothing in them is run. */
export async function chart(files: SourceFile[], catalog: Catalog): Promise<Chart> {
  const code = new Project(files);
  const types = new Set<string>();
  const sources: Record<string, string> = {};
  for (const dir of code.dirs) {
    for (const { body } of code.parsed(dir)) {
      for (const block of body.blocks) {
        if (block.type === 'resource' || block.type === 'data') types.add(block.labels[0] ?? '');
        if (block.type !== 'terraform') continue;
        for (const required of block.body.blocks.filter((b) => b.type === 'required_providers')) {
          for (const { name, expr } of required.body.attrs) {
            const source = expr.k === 'obj' ? expr.items.find(([k]) => k.k === 'lit' && k.v === 'source')?.[1] : undefined;
            if (source?.k === 'lit' && typeof source.v === 'string') sources[name] = source.v;
          }
        }
      }
    }
  }
  const lists = await catalog.open(types, sources);
  // each folder starts from scratch, so that they can't influence each other
  return { flows: code.roots.map((root) => analyze(new Project(files), root, lists)).sort((a, b) => b.nodes.length - a.nodes.length) };
}

/** Whether a push can have changed the chart. */
export const touchesChart = (paths: string[]) => paths.some(isTerraform);
