import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useMe } from './lib/me.tsx';
import { go, link, usePath } from './lib/router.ts';
import { Account, Privacy } from './pages/About.tsx';
import { Home } from './pages/Home.tsx';
import { Project } from './pages/Project.tsx';
import { Connect, Projects } from './pages/Projects.tsx';
import { SignIn } from './pages/SignIn.tsx';

const Editor = lazy(() => import('./pages/Editor.tsx').then((m) => ({ default: m.Editor })));

function Header() {
  const { user, known } = useMe();
  const { path } = usePath();
  const item = (to: string, text: string) => (
    <a {...link(to)} aria-current={path === to ? 'page' : undefined}>
      {text}
    </a>
  );
  return (
    <header className="top">
      <a className="brand" {...link('/')}>
        <img src="/favicon.svg" width="22" height="22" alt="" /> AWS Flow Analyzer
      </a>
      <nav>
        {item('/editor', 'Editor')}
        {user && item('/projects', 'Projects')}
        {known && (user ? item('/account', user.name) : item('/sign-in', 'Sign in'))}
      </nav>
    </header>
  );
}

/** Pages for people who are signed in. */
function Private({ children }: { children: ReactNode }) {
  const { user, known } = useMe();
  const { path } = usePath();
  useEffect(() => {
    if (known && !user) go(`/sign-in?next=${encodeURIComponent(path)}`, true);
  }, [known, user, path]);
  return user ? children : <main className="full" />;
}

const TITLES: Record<string, string> = { '/editor': 'Editor', '/projects': 'Projects', '/connect': 'Connect a repository', '/sign-in': 'Sign in', '/account': 'Account', '/privacy': 'Privacy' };

export function App() {
  const { path } = usePath();
  useEffect(() => void (document.title = TITLES[path] ? `${TITLES[path]} · AWS Flow Analyzer` : 'AWS Flow Analyzer'), [path]);
  const project = /^\/p\/([\w-]+)$/.exec(path)?.[1];
  return (
    <>
      <Header />
      {path === '/' ? (
        <Home />
      ) : path === '/editor' ? (
        <Suspense fallback={<main className="full" />}>
          <Editor />
        </Suspense>
      ) : project ? (
        <Project key={project} id={project} />
      ) : path === '/sign-in' ? (
        <SignIn />
      ) : path === '/privacy' ? (
        <Privacy />
      ) : path === '/projects' ? (
        <Private>
          <Projects />
        </Private>
      ) : path === '/connect' ? (
        <Private>
          <Connect />
        </Private>
      ) : path === '/account' ? (
        <Private>
          <Account />
        </Private>
      ) : (
        <main className="narrow message-page">
          This page does not exist. <a {...link('/')}>Go to the front page</a>
        </main>
      )}
    </>
  );
}
