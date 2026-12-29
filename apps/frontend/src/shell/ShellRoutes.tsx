import { Navigate, Outlet, useLocation, useNavigate, useParams } from '@tanstack/react-router';
import { AgentsFrame, ExtensionsView, askKoala } from '../features/engine';
import { HomePage } from '../features/home';
import { AppAt, AppCatalogue, AppNew, AppsPage, appTabOf, type AppTab } from '../features/apps';
import { MachineAdd, MachineAt, MachineRent, MachinesPage, machineTabOf, type MachineTab } from '../features/machines';
import { RunModelPage } from '../features/models';
import { Projects } from '../features/projects';
import { TemporalPanel, useShellContext } from '../features/infrastructure';
import { settingsSectionOf, settingsSectionsFor, useCan } from '../features/platform';
import SettingsView from './SettingsView';

export function LandingRoute() {
  const uses = useCan()('use');
  return <Navigate to={uses ? '/home' : '/projects'} replace />;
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
  const ctx = useShellContext();
  return (
    <Projects
      clusters={ctx?.clusters ?? []}
    />
  );
}
