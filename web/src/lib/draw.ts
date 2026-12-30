import { useEffect, useRef, useState } from 'react';
import type { Chart, SourceFile } from '../../../engine/src/index.ts';

const PATIENCE = 8000;

/** The chart of the code, a moment after the last key press. The last good one stays while a new one is made. */
export function useChart(files: SourceFile[]) {
  const [state, set] = useState<{ chart?: Chart; busy: boolean; error?: string }>({ busy: true });
  const worker = useRef<Worker>(undefined);
  const count = useRef(0);
  useEffect(() => {
    const n = ++count.current;
    let slow: ReturnType<typeof setTimeout>;
    const start = setTimeout(
      () => {
        set((s) => ({ ...s, busy: true }));
        worker.current ??= new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
        worker.current.onmessage = ({ data }) => {
          if (data.n !== count.current) return;
          clearTimeout(slow);
          set((s) => ({ chart: data.chart ?? s.chart, busy: false, error: data.error && 'The chart could not be drawn. Please try again in a moment.' }));
        };
        worker.current.postMessage({ n, files });
        slow = setTimeout(() => {
          worker.current?.terminate();
          worker.current = undefined;
          set((s) => ({ ...s, busy: false, error: 'This code takes too long to draw.' }));
        }, PATIENCE);
      },
      n === 1 ? 0 : 350,
    );
    return () => (clearTimeout(start), clearTimeout(slow));
  }, [files]);
  useEffect(() => () => (worker.current?.terminate(), (worker.current = undefined)), []);
  return state;
}
