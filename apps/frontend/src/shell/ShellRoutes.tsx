import { Navigate, useNavigate, useParams } from '@tanstack/react-router';
import { AppAt, AppCatalogue, AppNew, AppsPage, appTabOf, type AppTab } from '../features/apps';
import { VpsCatalog } from '../features/infrastructure';
import { GENERAL, ProjectPage, Projects, projectAtFrom, type ProjectAt } from '../features/projects';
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
    />
  );
}

export function ProjectsRoute() {
  const ctx = useShellContext();
  const navigate = useNavigate();
  return (
    <Projects
      clusters={ctx?.clusters ?? []}
      onOpen={(projectId) => void navigate({ to: '/projects/$projectId', params: { projectId } })}
    />
  );
}

export function ProjectRoute() {
  const params = useParams({ strict: false }) as { projectId: string; tab?: string; room?: string; branchId?: string; leafId?: string };
  const navigate = useNavigate();
  const at = projectAtFrom(params);
  if (!at) return <Navigate to="/projects/$projectId" params={{ projectId: params.projectId }} replace />;
  const go = ({ id: projectId, tab, room, branchId, leafId }: ProjectAt, how?: { replace: boolean }) => {
    const replace = how?.replace ?? false;
    if (tab === 'talk' && room && room !== GENERAL) void navigate({ to: '/projects/$projectId/talk/$room', params: { projectId, room }, replace });
    else if (tab === 'talk') void navigate({ to: '/projects/$projectId', params: { projectId }, replace });
    else if (tab === 'board' && branchId && leafId) void navigate({ to: '/projects/$projectId/board/$branchId/$leafId', params: { projectId, branchId, leafId }, replace });
    else if (tab === 'board' && branchId) void navigate({ to: '/projects/$projectId/board/$branchId', params: { projectId, branchId }, replace });
    else void navigate({ to: '/projects/$projectId/$tab', params: { projectId, tab }, replace });
  };
  return <ProjectPage at={at} onGo={go} onBack={() => void navigate({ to: '/projects' })} />;
}
