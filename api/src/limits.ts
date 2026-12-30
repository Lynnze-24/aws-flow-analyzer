import { createHash } from 'node:crypto';
import type { App } from './app.ts';
import { Problem } from './http.ts';
import { now } from './store.ts';

/** What: how many, in how many seconds. They keep the costs small and guessing passwords pointless. */
const MOST = {
  signUpFrom: [10, 86_400],
  signUpAll: [40, 86_400], // Cognito sends 50 emails a day
  emailTo: [5, 86_400],
  emailFrom: [15, 86_400],
  signInFrom: [60, 900],
  signInAs: [12, 900],
  codeFor: [12, 3_600],
  oauthFrom: [60, 900],
  saves: [300, 86_400],
  creates: [60, 86_400],
  pushes: [200, 86_400], // of one project
  pushesAll: [3_000, 86_400],
} as const;

export async function count(app: App, what: keyof typeof MOST, of = 'all') {
  const [most, seconds] = MOST[what];
  const slot = Math.floor(now() / seconds);
  // addresses are not kept as they are
  const key = createHash('sha256').update(of).digest('base64url').slice(0, 22);
  return (await app.table.add(`count#${what}#${key}`, `${slot}`, 'n', 1, (slot + 2) * seconds)) <= most;
}

export async function limit(app: App, what: keyof typeof MOST, of?: string) {
  if (!(await count(app, what, of))) throw new Problem(429, 'That is a lot of tries. Please wait a while, then try again.');
}
