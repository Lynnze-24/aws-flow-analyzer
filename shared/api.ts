/* What the website and the API say to each other. */
import type { Flow, SourceFile } from '../engine/src/index.ts';

export type Way = 'password' | 'google' | 'github';

export interface User {
  id: string;
  name: string;
  email: string;
  /** the ways this person has signed in so far */
  ways: Way[];
  github?: string;
}

export interface Me {
  user: User | null;
  /** which of the two are set up */
  google: boolean;
  github: boolean;
}

export interface Commit {
  sha: string;
  message: string;
  author: string;
  branch: string;
  url: string;
}

export interface ChartInfo {
  id: string;
  at: string;
  state: 'waiting' | 'ready' | 'failed';
  /** why there is no chart, in words for the reader */
  problem?: string;
  commit?: Commit;
  services?: number;
  resources?: number;
}

export interface Project {
  id: string;
  name: string;
  /** code: written in the editor. github: drawn from a repository at every push */
  kind: 'code' | 'github';
  repo?: { name: string; url: string; private: boolean };
  /** set when the repository can't be read any more */
  disconnected?: string;
  updated: string;
  latest?: ChartInfo;
}

export interface ProjectPage {
  project: Project;
  charts: ChartInfo[];
  /** whether the person who asks may change it */
  own: boolean;
}

export interface ChartData {
  files: SourceFile[];
  flows: Flow[];
  /** files that were left out because the repository has too many */
  skipped?: number;
}

export interface Repo {
  id: number;
  name: string;
  private: boolean;
  /** the account or organisation that gave access */
  installation: number;
}

export interface RepoList {
  /** null: GitHub has not been asked yet, or too long ago */
  repos: Repo[] | null;
  /** where access to more repositories is given */
  install: string;
}

export const LIMITS = {
  projects: 20,
  charts: 100,
  /** of one project's code */
  files: 400,
  bytes: 3_000_000,
  name: 80,
};

export const SHOWCASE = 'personal-assistant';
