import { Navigate, useNavigate, useParams } from '@tanstack/react-router';
import { AppAt, AppCatalogue, AppNew, AppsPage, appTabOf, type AppTab } from '../features/apps';
import { VpsCatalog } from '../features/infrastructure';
import { Projects } from '../features/projects';
import { useShellContext } from '../features/infrastructure';
import { useCan } from '../features/platform';

export function LandingRoute() {
  const uses = useCan()('use');
  return <Navigate to={uses ? '/chat' : '/projects'} replace />;
}

export function VpsCatalogRoute() {
  return <VpsCatalog />;
}

export function AppRoute() {
  const { id, tab } = useParams({ strict: false }) as { id: string; tab?: string };
  const named = appTabOf(tab);
  if (tab !== undefined && named === undefined) return <Navigate to="/apps/$id" params={{ id }} replace />;
  return <AppShown id={id} tab={named ?? 'overview'} />;
}

function AppShown({ id, tab }: { id: string; tab: AppTab }) {
  const ctx = useShellContext();
  const navigate = useNavigate();
  const onTab = (next: AppTab) => {
    if (next === 'overview') void navigate({ to: '/apps/$id', params: { id } });
    else void navigate({ to: '/apps/$id/$tab', params: { id, tab: next } });
  };
  return (
    <AppAt
      id={id}
      tab={tab}
      deployments={ctx?.deployments ?? []}
      read={ctx?.appsRead ?? false}
      clusters={ctx?.clusters ?? []}
      onTab={onTab}
      onBack={() => void navigate({ to: '/apps' })}
    />
  );
}

export function AppsRoute() {
  const ctx = useShellContext();
  return <AppsPage deployments={ctx?.deployments ?? []} clusters={ctx?.clusters ?? []} read={ctx?.appsRead ?? false} />;
}

export function AppCatalogueRoute() {
  const navigate = useNavigate();
  return <AppCatalogue onBack={() => void navigate({ to: '/apps' })} />;
}

export function AppNewRoute() {
  const ctx = useShellContext();
  const navigate = useNavigate();
  const { appType } = useParams({ strict: false }) as { appType: string };
  return (
    <AppNew
      appType={appType}
      clusters={ctx?.clusters ?? []}
      deployments={ctx?.deployments ?? []}
      onDeploy={(payload) => ctx?.deployApp(payload)}
      onBack={() => void navigate({ to: '/apps/new' })}
      onAppType={(chosen) => void navigate({ to: '/apps/new/$appType', params: { appType: chosen }, replace: true })}
    />
  );
}

export function ProjectsRoute() {
  const ctx = useShellContext();
  return (
    <Projects
      clusters={ctx?.clusters ?? []}
    />
  );
}
