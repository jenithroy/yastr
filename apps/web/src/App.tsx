import { lazy, Suspense, useEffect, useState } from 'react';
import { applyWorkspaceTheme } from './hooks/useTheme';
import { LandingPage } from './pages/LandingPage';

const WorkspaceShell = lazy(() =>
  import('./WorkspaceShell').then((m) => ({ default: m.WorkspaceShell })),
);
const BlogPage = lazy(() =>
  import('./pages/BlogPage').then((m) => ({ default: m.BlogPage })),
);
const BlogPostPage = lazy(() =>
  import('./pages/BlogPostPage').then((m) => ({ default: m.BlogPostPage })),
);

function isAppRoute(pathname: string): boolean {
  return pathname === '/app' || pathname.startsWith('/app/') || pathname === '/login';
}

function RouteLoadingFallback({ darkWorkspace }: { darkWorkspace?: boolean }) {
  return (
    <div
      className={
        darkWorkspace
          ? 'yastr-workspace flex min-h-screen items-center justify-center text-xs text-zinc-400'
          : 'flex min-h-screen items-center justify-center bg-[#050505] text-xs text-zinc-400'
      }
    >
      <span className="h-2 w-2 rounded-full bg-blue-500 animate-pulse mr-2.5" />
      Loading...
    </div>
  );
}

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (isAppRoute(pathname)) {
    const saved = (() => {
      try {
        return window.localStorage.getItem('yastr_workspace_theme');
      } catch {
        return null;
      }
    })();
    applyWorkspaceTheme(saved === 'dark' ? 'dark' : 'light');
    return (
      <Suspense fallback={<RouteLoadingFallback darkWorkspace />}>
        <WorkspaceShell />
      </Suspense>
    );
  }

  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/blog') {
    return (
      <Suspense fallback={<RouteLoadingFallback />}>
        <BlogPage initialCategory="All" />
      </Suspense>
    );
  }
  if (normalizedPath === '/research') {
    return (
      <Suspense fallback={<RouteLoadingFallback />}>
        <BlogPage initialCategory="Research" />
      </Suspense>
    );
  }
  if (normalizedPath.startsWith('/blog/')) {
    const slug = decodeURIComponent(normalizedPath.slice('/blog/'.length));
    return (
      <Suspense fallback={<RouteLoadingFallback />}>
        <BlogPostPage slug={slug} />
      </Suspense>
    );
  }

  return <LandingPage />;
}
