import { Navigate, Outlet, useLocation, useNavigate, useParams } from '@tanstack/react-router';
import { AgentsFrame, ExtensionsView, askKoala } from '../features/engine';
import { HomePage } from '../features/home';
import { AppAt, AppCatalogue, AppNew, AppsPage, appTabOf, type AppTab } from '../features/apps';
import { MachineAdd, MachineAt, MachineRent, MachinesPage, machineTabOf, type MachineTab } from '../features/machines';
import { RunModelPage } from '../features/models';
import { GENERAL, NewProject, ProjectPage, Projects, projectAtFrom, useTalk, type ProjectAt } from '../features/projects';
import { TemporalPanel, useShellContext } from '../features/infrastructure';
import { settingsSectionOf, settingsSectionsFor, useCan } from '../features/platform';
import SettingsView from './SettingsView';

export function LandingRoute() {
  const uses = useCan()('use');
  return uses ? <Navigate to="/home" replace /> : <LastRoom />;
}

function LastRoom() {
  const { projects, settled } = useTalk();
  if (!settled) return <p role="status" className="p-6 text-sm text-slate-400">Opening the room you were last in…</p>;
  const [last] = (projects ?? []).flatMap(({ id, lastRoom }) => (lastRoom ? [{ id, ...lastRoom }] : [])).sort((a, b) => b.at.localeCompare(a.at));
  if (!last) return <Navigate to="/projects" replace />;
  if (last.room === GENERAL) return <Navigate to="/projects/$projectId" params={{ projectId: last.id }} replace />;
  return <Navigate to="/projects/$projectId/talk/$room" params={{ projectId: last.id, room: last.room }} replace />;
}

export function HomeRoute() {
  const ctx = useShellContext();
  const navigate = useNavigate();
  const uses = useCan()('use');
  if (!uses) return null;
  return (
    <HomePage
      deployments={ctx?.deployments ?? []}
      clusters={ctx?.clusters ?? []}
      appsRead={ctx?.appsRead ?? false}
      onAsk={async (text) => {
        const conversationId = await askKoala(text);
        await navigate({ to: '/chat/$conversationId', params: { conversationId } });
      }}
    />
  );
}

export function ActivityRoute() {
  const navigate = useNavigate();
  return <TemporalPanel onBack={() => void navigate({ to: '/home' })} />;
}

export function AgentsRoute() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  return <AgentsFrame pathname={pathname} onOpen={(path) => void navigate({ to: path })}><Outlet /></AgentsFrame>;
}

export function AgentsExtensionsRoute() {
  return <div className="h-full overflow-y-auto px-6 pb-8 max-[760px]:px-4"><ExtensionsView /></div>;
}

export function SettingsRoute() {
  const { section } = useParams({ strict: false }) as { section?: string };
  const can = useCan();
  const named = settingsSectionOf(section);
  if (named === undefined || !settingsSectionsFor(can).some((one) => one.id === named)) return <Navigate to="/settings" replace />;
  return <SettingsView section={named} />;
}

export function MachinesRoute() {
  const ctx = useShellContext();
  return <MachinesPage clusters={ctx?.clusters ?? []} />;
}

export function MachineAddRoute() {
  const navigate = useNavigate();
  return <MachineAdd onBack={() => void navigate({ to: '/machines' })} />;
}

export function ModelRunRoute() {
  const navigate = useNavigate();
  const { machine } = useParams({ strict: false }) as { machine?: string };
  return <RunModelPage key={machine ?? ''} machine={machine} onBack={() => void navigate({ to: '/models' })} />;
}

export function MachineRentRoute() {
  const navigate = useNavigate();
  return <MachineRent onBack={() => void navigate({ to: '/machines' })} />;
}

function useOpened<Tab extends string>(place: '/apps' | '/machines', tabOf: (name: string | undefined) => Tab | undefined) {
  const { id, tab } = useParams({ strict: false }) as { id: string; tab?: string };
  const navigate = useNavigate();
  const named = tabOf(tab);
  return {
    id,
    tab: named,
    unknown: tab !== undefined && named === undefined,
    onTab: (next: Tab) => void navigate(next === 'overview' ? { to: `${place}/$id`, params: { id } } : { to: `${place}/$id/$tab`, params: { id, tab: next } }),
    onBack: () => void navigate({ to: place }),
  };
}

type Opened<Tab extends string> = { id: string; tab: Tab; onTab: (next: Tab) => void; onBack: () => void };

export function MachineRoute() {
  const opened = useOpened('/machines', machineTabOf);
  if (opened.unknown) return <Navigate to="/machines/$id" params={{ id: opened.id }} replace />;
  return <MachineShown id={opened.id} tab={opened.tab ?? 'overview'} onTab={opened.onTab} onBack={opened.onBack} />;
}

function MachineShown(opened: Opened<MachineTab>) {
  const ctx = useShellContext();
  return <MachineAt {...opened} clusters={ctx?.clusters ?? []} deployments={ctx?.deployments ?? []} />;
}

export function AppRoute() {
  const opened = useOpened('/apps', appTabOf);
  if (opened.unknown) return <Navigate to="/apps/$id" params={{ id: opened.id }} replace />;
  return <AppShown id={opened.id} tab={opened.tab ?? 'overview'} onTab={opened.onTab} onBack={opened.onBack} />;
}

function AppShown(opened: Opened<AppTab>) {
  const ctx = useShellContext();
  return <AppAt {...opened} deployments={ctx?.deployments ?? []} read={ctx?.appsRead ?? false} clusters={ctx?.clusters ?? []} />;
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
  const navigate = useNavigate();
  return (
    <Projects
      onOpen={(projectId) => void navigate({ to: '/projects/$projectId', params: { projectId } })}
      onNew={() => void navigate({ to: '/projects/new' })}
    />
  );
}

export function ProjectNewRoute() {
  const ctx = useShellContext();
  const navigate = useNavigate();
  const uses = useCan()('use');
  if (!uses) return <Navigate to="/projects" replace />;
  return (
    <NewProject
      clusters={ctx?.clusters ?? []}
      onOpen={(projectId) => void navigate({ to: '/projects/$projectId', params: { projectId } })}
      onBack={() => void navigate({ to: '/projects' })}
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
