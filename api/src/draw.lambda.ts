import type { SQSEvent } from 'aws-lambda';
import { readFile } from 'node:fs/promises';
import { Catalog } from '../../engine/src/index.ts';
import { realApp, type Job } from './app.ts';
import { drawJob, drawShowcase } from './draw.ts';

const app = realApp();
/** Next to this file in the deployed function. */
const list = async (file: string) => JSON.parse(await readFile(new URL(`./catalog/${file}.json`, import.meta.url), 'utf8'));
let catalog: Catalog | undefined;
const TRIES = Number(process.env.TRIES ?? 3);

export async function handler(event: SQSEvent | { showcase: true }) {
  if ('showcase' in event) return drawShowcase(app);
  catalog ??= new Catalog(await list('index'), list);
  // one message at a time
  for (const { body, attributes } of event.Records) await drawJob(app, catalog, JSON.parse(body) as Job, Number(attributes.ApproximateReceiveCount) >= TRIES);
}
