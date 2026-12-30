import { useState } from 'react';
import { api } from '../lib/api.ts';
import { Sure } from '../lib/ask.tsx';
import { useMe } from '../lib/me.tsx';
import { go } from '../lib/router.ts';

const WAYS = { password: 'Email and password', google: 'Google', github: 'GitHub' };

export function Account() {
  const { user, reload } = useMe();
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const leave = (work: Promise<unknown>) => work.then(() => (go('/'), reload()), (e: Error) => setError(e.message));
  if (!user) return null;
  return (
    <main className="narrow">
      <h1>{user.name}</h1>
      <p>{user.email}</p>
      <p className="hint">You sign in with {user.ways.map((w) => WAYS[w]).join(', ')}.</p>
      {error && <p className="message bad">{error}</p>}
      <p className="actions">
        <button type="button" className="button second" onClick={() => leave(api.signOut())}>
          Sign out
        </button>
        {!asking && (
          <button type="button" className="quiet" onClick={() => setAsking(true)}>
            Delete account
          </button>
        )}
      </p>
      {asking && <Sure question="Delete your account, your projects and all their charts? This can not be undone." onYes={() => void leave(api.deleteAccount())} onNo={() => setAsking(false)} />}
    </main>
  );
}

export function Privacy() {
  return (
    <main className="narrow prose">
      <h1>What is stored about you</h1>
      <p>AWS Flow Analyzer draws flow charts from Terraform code. This page says what it keeps to do that.</p>
      <h2>Your account</h2>
      <p>Your email address, your name, and the number that identifies you at Google or GitHub if you sign in with them. Google is asked for your name and email address, nothing else. Your password is kept by Amazon Cognito and can't be read by anyone.</p>
      <h2>Your code</h2>
      <p>What you write in the editor stays in your browser until you save it as a project. For a connected repository, the Terraform files of each push are stored together with the chart. Files with values, such as terraform.tfvars, and state files are never read. The last 100 charts of a project are kept.</p>
      <p>Your projects are visible to you only.</p>
      <h2>GitHub</h2>
      <p>The app gets read access to the repositories you choose. It can't change anything in them. You can take the access back at any time in your GitHub settings, and pushes stop making charts.</p>
      <h2>Cookies</h2>
      <p>One cookie keeps you signed in, for 30 days. There is no tracking and there are no ads. Nothing is sold or given to others.</p>
      <h2>Where, and how to delete it</h2>
      <p>Everything is stored with Amazon Web Services in Singapore. Deleting a project deletes its code and charts. Deleting your account, on the account page, deletes everything above.</p>
      <h2>Contact</h2>
      <p>
        Questions: open an issue at{' '}
        <a href="https://github.com/Lynnze-24/aws-flow-analyzer/issues" target="_blank" rel="noreferrer">
          github.com/Lynnze-24/aws-flow-analyzer
        </a>
        .
      </p>
    </main>
  );
}
