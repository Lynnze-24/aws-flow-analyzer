import { useCallback, useEffect, useState } from 'react';
import type { ChartData, Me, Project, ProjectPage, RepoList } from '../../../shared/api.ts';
import type { SourceFile } from '../../../engine/src/index.ts';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError('No connection to the server. Check your internet connection and try again.', 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error ?? 'Something went wrong. Please try again.', response.status, data.code);
  return data as T;
}

const at = encodeURIComponent;
export const api = {
  me: () => call<Me>('GET', '/api/me'),
  signUp: (email: string, password: string) => call<{ confirm: boolean }>('POST', '/auth/signup', { email, password }),
  confirm: (email: string, code: string, password?: string) => call<{ signedIn: boolean }>('POST', '/auth/confirm', { email, code, password }),
  resend: (email: string) => call('POST', '/auth/resend', { email }),
  signIn: (email: string, password: string) => call('POST', '/auth/signin', { email, password }),
  forgot: (email: string) => call('POST', '/auth/forgot', { email }),
  reset: (email: string, code: string, password: string) => call<{ signedIn: boolean }>('POST', '/auth/reset', { email, code, password }),
  signOut: () => call('POST', '/auth/signout', {}),
  deleteAccount: () => call('DELETE', '/api/me'),
  projects: () => call<{ projects: Project[] }>('GET', '/api/projects'),
  project: (id: string) => call<ProjectPage>('GET', `/api/projects/${at(id)}`),
  chart: (id: string, chart: string) => call<ChartData>('GET', `/api/projects/${at(id)}/charts/${at(chart)}`),
  create: (name: string, files: SourceFile[]) => call<{ project: Project }>('POST', '/api/projects', { name, files }),
  connect: (repo: number) => call<{ project: Project }>('POST', '/api/projects', { repo }),
  save: (id: string, change: { name?: string; files?: SourceFile[] }) => call<{ project: Project }>('PUT', `/api/projects/${at(id)}`, change),
  remove: (id: string) => call('DELETE', `/api/projects/${at(id)}`),
  repos: () => call<RepoList>('GET', '/api/repos'),
};

/** Asks for something and keeps the answer, with a way to ask again. */
export function useAnswer<T>(ask: (() => Promise<T>) | undefined, key: string) {
  const [state, set] = useState<{ key: string; value?: T; error?: Error }>({ key });
  const load = useCallback(() => {
    if (!ask) return Promise.resolve();
    return ask().then(
      (value) => set({ key, value }),
      (error: Error) => set((old) => ({ key, value: old.key === key ? old.value : undefined, error })),
    );
    // the key says what is asked for
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, !ask]);
  useEffect(() => void load(), [load]);
  const fresh = state.key === key;
  return { value: fresh ? state.value : undefined, error: fresh ? state.error : undefined, reload: load };
}

export const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.round(minutes / 60), 'hour'] : [Math.round(minutes / 1440), 'day'];
  return n > 30 && unit === 'day' ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : `${n} ${unit}${n === 1 ? '' : 's'} ago`;
};
