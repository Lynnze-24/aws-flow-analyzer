import { useSyncExternalStore, type MouseEvent } from 'react';

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
addEventListener('popstate', changed);

export function go(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  const samePage = to.split('?')[0] === location.pathname;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  if (!samePage) scrollTo(0, 0);
  changed();
}

export function usePath() {
  const url = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => location.pathname + location.search,
  );
  const [path, query = ''] = url.split('?');
  return { path, query: new URLSearchParams(query) };
}

/** Changes one value after the "?" and keeps the rest. */
export function setQuery(values: Record<string, string | undefined>, replace = false) {
  const query = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(values)) v === undefined ? query.delete(k) : query.set(k, v);
  const text = query.toString();
  go(location.pathname + (text ? `?${text}` : ''), replace);
}

/** For links inside the app: no page load, but a new tab still works. */
export const link = (to: string) => ({
  href: to,
  onClick: (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    go(to);
  },
});
