import { startTransition, useEffect, useState } from 'react';
import { useRouter, type NavigateOptions } from '@tanstack/react-router';
import { parseHash, useShellStore, type ViewName } from '../features/platform';

function useSafeRouter() {
  const router = useRouter({ warn: false });
  const [pathname, setPathname] = useState(() => (router?.state?.location?.pathname as string) ?? null);

  useEffect(() => {
    if (!router?.subscribe) return;
    return router.subscribe('onResolved', (evt) => {
      setPathname(evt.toLocation.pathname);
    });
  }, [router]);

  return {
    pathname,
    navigate: router ? (opts: NavigateOptions) => router.navigate(opts) : null,
  };
}

export interface Menu {
  pathname: string;
  go: (view: ViewName, path: string) => void;
}

export function useMenu(): Menu {
  const view = useShellStore((s) => s.view);
  const setView = useShellStore((s) => s.setView);
  const { pathname: routerPath, navigate } = useSafeRouter();
  const [currentHash, setCurrentHash] = useState(() => window.location.hash);

  useEffect(() => {
    const handleHash = () => setCurrentHash(window.location.hash);
    window.addEventListener('hashchange', handleHash);
    window.addEventListener('popstate', handleHash);
    return () => {
      window.removeEventListener('hashchange', handleHash);
      window.removeEventListener('popstate', handleHash);
    };
  }, []);

  const pathname = routerPath || `/${[view, ...(parseHash(currentHash)?.path ?? [])].join('/')}`;

  const go = (targetView: ViewName, address: string) => {
    startTransition(() => {
      setView(targetView);
      const path = address.replace(/^#/, '');
      const hash = `#${path}`;
      window.location.hash = hash;
      setCurrentHash(hash);
      if (navigate) {
        void navigate({ to: path as NonNullable<NavigateOptions['to']> });
      }
    });
  };

  return { pathname, go };
}
