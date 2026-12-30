import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Me } from '../../../shared/api.ts';
import { api } from './api.ts';

interface Who extends Me {
  /** false until the server has answered */
  known: boolean;
  reload: () => Promise<void>;
}

const Context = createContext<Who>({ user: null, google: false, github: false, known: false, reload: async () => {} });
export const useMe = () => useContext(Context);

export function MeProvider({ children }: { children: ReactNode }) {
  const [me, set] = useState<Me & { known: boolean }>({ user: null, google: true, github: true, known: false });
  const who = useMemo(
    () => ({
      ...me,
      reload: () =>
        api.me().then(
          (m) => set({ ...m, known: true }),
          () => set((m) => ({ ...m, known: true })),
        ),
    }),
    [me],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void who.reload(), []);
  return <Context value={who}>{children}</Context>;
}
