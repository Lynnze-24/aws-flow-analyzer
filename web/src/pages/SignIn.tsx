import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/me.tsx';
import { go, link, usePath } from '../lib/router.ts';

type Step = 'in' | 'up' | 'code' | 'forgot' | 'reset';
const TITLES: Record<Step, string> = { in: 'Sign in', up: 'Create an account', code: 'Check your email', forgot: 'New password', reset: 'New password' };

/** Only paths of this app, never another website. */
const safeNext = (next: string | null) => (next && /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : '/projects');

export function SignIn({ start = 'in' }: { start?: Step }) {
  const { google, github, reload } = useMe();
  const { query } = usePath();
  const next = safeNext(query.get('next'));
  const [step, setStep] = useState<Step>(start);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | undefined>(query.get('problem') ? { text: PROBLEMS[query.get('problem')!] ?? PROBLEMS.other, bad: true } : undefined);
  const to = (s: Step, text?: string) => (setStep(s), setCode(''), setMessage(text ? { text, bad: false } : undefined));
  const done = async () => (await reload(), go(next));

  const steps: Record<Step, () => Promise<unknown>> = {
    in: () => api.signIn(email, password).then(done),
    up: () => api.signUp(email, password).then(({ confirm }) => (confirm ? to('code') : api.signIn(email, password).then(done))),
    code: () => api.confirm(email, code.trim(), password || undefined).then(({ signedIn }) => (signedIn ? done() : to('in', 'Your email address is confirmed. You can sign in now.'))),
    forgot: () => api.forgot(email).then(() => to('reset')),
    reset: () => api.reset(email, code.trim(), password).then(({ signedIn }) => (signedIn ? done() : to('in', 'Your password is changed. You can sign in now.'))),
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(undefined);
    try {
      await steps[step]();
    } catch (error) {
      if ((error as ApiError).code === 'confirm') to('code', 'We sent a code to your email address when you created the account. Enter it to finish.');
      else setMessage({ text: (error as Error).message, bad: true });
    } finally {
      setBusy(false);
    }
  };
  const after = encodeURIComponent(next);

  return (
    <main className="sign-in">
      <h1>{TITLES[step]}</h1>
      {message && (
        <p className={`message${message.bad ? ' bad' : ''}`} role="status">
          {message.text}
        </p>
      )}
      {(step === 'in' || step === 'up') && (google || github) && (
        <>
          <div className="providers">
            {google && (
              <a className="button second" href={`/auth/google?next=${after}`}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path fill="#4285f4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2-1.9 3.2-4.7 3.2-8Z" />
                  <path fill="#34a853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1-3.7 1-2.9 0-5.3-1.9-6.2-4.5H2.2v2.8A11 11 0 0 0 12 23Z" />
                  <path fill="#fbbc05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7.1H2.2a11 11 0 0 0 0 9.8l3.6-2.8Z" />
                  <path fill="#ea4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.6l3.2-3.1A11 11 0 0 0 2.2 7.1l3.6 2.8C6.7 7.3 9.1 5.4 12 5.4Z" />
                </svg>
                Continue with Google
              </a>
            )}
            {github && (
              <a className="button second" href={`/auth/github?next=${after}`}>
                <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
                  <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.19c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
                </svg>
                Continue with GitHub
              </a>
            )}
          </div>
          <p className="or">or with your email address</p>
        </>
      )}
      {step === 'code' && <p>We sent a code to {email}. It can take a minute, and may be in the spam folder.</p>}
      {step === 'reset' && <p>If {email} has an account, a code is on its way to it.</p>}
      <form onSubmit={submit}>
        {step !== 'reset' && step !== 'code' && (
          <label>
            Email
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        )}
        {(step === 'code' || step === 'reset') && (
          <label>
            Code
            <input inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{6}\s*" title="The six digits from the email" required value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
        )}
        {(step === 'in' || step === 'up' || step === 'reset') && (
          <label>
            {step === 'reset' ? 'New password' : 'Password'}
            <input type="password" autoComplete={step === 'in' ? 'current-password' : 'new-password'} minLength={step === 'in' ? 1 : 10} required value={password} onChange={(e) => setPassword(e.target.value)} />
            {step !== 'in' && <small>At least 10 characters</small>}
          </label>
        )}
        <button className="button" disabled={busy}>
          {{ in: 'Sign in', up: 'Create account', code: 'Confirm', forgot: 'Send a code', reset: 'Change password' }[step]}
        </button>
      </form>
      <p className="other-ways">
        {step === 'in' && (
          <>
            <button type="button" className="quiet" onClick={() => to('up')}>
              Create an account
            </button>
            <button type="button" className="quiet" onClick={() => to('forgot')}>
              Forgot your password?
            </button>
          </>
        )}
        {step === 'code' && (
          <button type="button" className="quiet" onClick={() => api.resend(email).then(() => setMessage({ text: 'A new code is on its way.', bad: false }), (e: Error) => setMessage({ text: e.message, bad: true }))}>
            Send a new code
          </button>
        )}
        {step !== 'in' && (
          <button type="button" className="quiet" onClick={() => to('in')}>
            Back to sign in
          </button>
        )}
      </p>
      <p className="hint">
        <a {...link('/privacy')}>What is stored about you</a>
      </p>
    </main>
  );
}

const PROBLEMS: Record<string, string> = {
  cancelled: 'You stopped the sign-in. You can try again.',
  expired: 'The sign-in took too long. Please try again.',
  email: 'That account has no confirmed email address. Confirm it there first, or sign in another way.',
  taken: 'That GitHub or Google account belongs to another account here. Sign out, then sign in with it.',
  busy: 'There are too many sign-ins right now. Please try again in a few minutes.',
  other: 'The sign-in did not work. Please try again.',
};
