import { Catalog, chart, type SourceFile } from '../../../engine/src/index.ts';

/* Draws the chart of the code in the editor, in the reader's own browser: the code isn't sent anywhere. */
const get = async (file: string) => {
  const response = await fetch(`/catalog/${file}.json`);
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return response.json();
};
let catalog: Promise<Catalog> | undefined;

onmessage = async ({ data }: MessageEvent<{ n: number; files: SourceFile[] }>) => {
  try {
    catalog ??= get('index').then((index) => new Catalog(index, get));
    postMessage({ n: data.n, chart: await chart(data.files, await catalog) });
  } catch (error) {
    catalog = undefined;
    postMessage({ n: data.n, error: (error as Error).message });
  }
};
