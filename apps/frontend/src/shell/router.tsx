import {
  createRootRoute,
  createRoute,
  createRouter,
  createHashHistory,
  Navigate,
  type RouterHistory,
} from '@tanstack/react-router';
import { RootLayout } from './RootLayout';
import { AppCatalogueRoute, AppNewRoute, AppRoute, AppsRoute, LandingRoute, MachineAddRoute, MachineRentRoute, MachineRoute, MachinesRoute, ModelRunRoute, ProjectsRoute, SettingsRoute } from './ShellRoutes';
import { ChatPage } from '../features/engine';
import { TemporalPanel } from '../features/infrastructure';
import { InfrastructureView } from '../features/infrastructure';
import { MonitoringDetailRedirect } from '../features/infrastructure';
import { Puzzle } from 'lucide-react';
import { ProcedureExplorer } from '../features/engine';
import { AgentExplorer } from '../features/engine';
import { ToolExplorer } from '../features/engine';
import { McpServerExplorer } from '../features/engine';
import { DependencyExplorer } from '../features/engine';
import { ExtensionsView } from '../features/engine';
import { ModelsPage } from '../features/models';
import { StudioFrame } from '../features/engine';
import { TreeTypes } from '../features/projects';

export const rootRoute = createRootRoute({
  component: RootLayout,
  notFoundComponent: LandingRoute,
});

export const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: LandingRoute,
});

export const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  component: () => <Navigate to="/chat" replace />,
});

export const joinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/join',
  component: () => <Navigate to="/chat" replace />,
});

export const projectsOnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects-on',
  component: () => <Navigate to="/chat" replace />,
});

export const removeAccountRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/remove-account',
  component: () => <Navigate to="/settings" replace />,
});

export const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/chat',
  component: ChatPage,
});

export const chatConvRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/chat/$conversationId',
  component: ChatPage,
});

export const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects',
  component: ProjectsRoute,
});

export const projectDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/project/$projectId',
  component: ProjectsRoute,
});

export const treeDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/tree/$treeId',
  component: ProjectsRoute,
});

export const treeBranchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/tree/$treeId/$branchId',
  component: ProjectsRoute,
});

export const treeLeafRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/tree/$treeId/$branchId/$leafId',
  component: ProjectsRoute,
});

export const projectFilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/project/$projectId/files',
  component: ProjectsRoute,
});

export const treeFilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/tree/$treeId/files',
  component: ProjectsRoute,
});

export const projectReleasesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/project/$projectId/releases',
  component: ProjectsRoute,
});

export const treeReleasesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/tree/$treeId/releases',
  component: ProjectsRoute,
});

export const projectSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/project/$projectId/settings',
  component: ProjectsRoute,
});

export const treeSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/tree/$treeId/settings',
  component: ProjectsRoute,
});

export const infrastructureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/infrastructure',
  component: InfrastructureView,
});

export const infrastructureTabRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/infrastructure/$tab',
  component: InfrastructureView,
});

const toTab = (tab: string) => () => <Navigate to="/infrastructure/$tab" params={{ tab }} replace />;

export const appsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/apps', component: AppsRoute });
export const appCatalogueRoute = createRoute({ getParentRoute: () => rootRoute, path: '/apps/new', component: AppCatalogueRoute });
export const appNewRoute = createRoute({ getParentRoute: () => rootRoute, path: '/apps/new/$appType', component: AppNewRoute });
export const appRoute = createRoute({ getParentRoute: () => rootRoute, path: '/apps/$id', component: AppRoute });
export const appTabRoute = createRoute({ getParentRoute: () => rootRoute, path: '/apps/$id/$tab', component: AppRoute });
export const machinesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/machines', component: MachinesRoute });
export const machineAddRoute = createRoute({ getParentRoute: () => rootRoute, path: '/machines/add', component: MachineAddRoute });
export const machineRentRoute = createRoute({ getParentRoute: () => rootRoute, path: '/machines/rent', component: MachineRentRoute });
export const machineRoute = createRoute({ getParentRoute: () => rootRoute, path: '/machines/$id', component: MachineRoute });
export const machineTabRoute = createRoute({ getParentRoute: () => rootRoute, path: '/machines/$id/$tab', component: MachineRoute });
export const modelsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/models', component: ModelsPage });
export const modelRunRoute = createRoute({ getParentRoute: () => rootRoute, path: '/models/run', component: ModelRunRoute });
export const modelRunOnRoute = createRoute({ getParentRoute: () => rootRoute, path: '/models/run/$machine', component: ModelRunRoute });
export const runningRedirect =createRoute({ getParentRoute: () => rootRoute, path: '/running', component: toTab('running') });
export const monitoringRedirect = createRoute({ getParentRoute: () => rootRoute, path: '/monitoring', component: () => <Navigate to="/infrastructure" replace /> });

export const monitoringDetailRedirect = createRoute({ getParentRoute: () => rootRoute, path: '/monitoring/$kind/$id', component: MonitoringDetailRedirect });

export const temporalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/temporal',
  component: TemporalPanel,
});

export const engineRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/engine',
  component: () => <Navigate to="/studio/agents" replace />,
});

export const evalsRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/evals',
  component: () => <Navigate to="/studio/agents" replace />,
});

export const memoriesRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/memories',
  component: () => <Navigate to="/studio/agents/$slug/$part" params={{ slug: 'memory-keeper', part: 'memories' }} replace />,
});

export const treeTypesRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tree-types',
  component: () => <Navigate to="/studio/tree-types" replace />,
});

export const studioRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio',
  component: () => <Navigate to="/studio/agents" replace />,
});

export const studioAgentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/agents',
  component: AgentExplorer,
});

export const studioAgentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/agents/$slug',
  component: AgentExplorer,
});

export const studioAgentPartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/agents/$slug/$part',
  component: AgentExplorer,
});

export const studioToolPartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/tools/$name/$part',
  component: ToolExplorer,
});

export const studioToolsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/tools',
  component: ToolExplorer,
});

export const studioToolRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/tools/$name',
  component: ToolExplorer,
});

export const studioMcpServersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/mcp-servers',
  component: McpServerExplorer,
});

export const studioMcpServerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/mcp-servers/$id',
  component: McpServerExplorer,
});

export const studioMcpServerPartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/mcp-servers/$id/$part',
  component: McpServerExplorer,
});

export const studioDependenciesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/dependencies',
  component: DependencyExplorer,
});

export const studioDependencyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/dependencies/$name',
  component: DependencyExplorer,
});

export const studioProceduresRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/procedures',
  component: ProcedureExplorer,
});

export const studioProcedureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/procedures/$procedureId',
  component: ProcedureExplorer,
});

export const studioTreeTypesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/tree-types',
  component: TreeTypes,
});

export const studioTreeTypeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/tree-types/$typeId',
  component: TreeTypes,
});

export const studioTreeTypePartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/tree-types/$typeId/$part',
  component: TreeTypes,
});

export const studioProcedurePartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/procedures/$procedureId/$part',
  component: ProcedureExplorer,
});

export const studioExtensionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/extensions',
  component: () => <StudioFrame title="Extensions" icon={Puzzle}><ExtensionsView /></StudioFrame>,
});

export const oldProcedureRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/studio/$procedureId',
  component: function OldProcedure() {
    const { procedureId } = oldProcedureRedirect.useParams();
    return <Navigate to="/studio/procedures/$procedureId" params={{ procedureId }} replace />;
  },
});

export const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsRoute });
export const settingsSectionRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings/$section', component: SettingsRoute });

export const groveRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/grove',
  component: () => <Navigate to="/projects" replace />,
});

export const treesRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/trees',
  component: () => <Navigate to="/projects" replace />,
});

export const boardRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/board',
  component: () => <Navigate to="/projects" replace />,
});

export const routeTree = rootRoute.addChildren([
  adminRoute,
  removeAccountRoute,
  joinRoute,
  projectsOnRoute,
  indexRoute,
  chatRoute,
  chatConvRoute,
  projectsRoute,
  projectDetailRoute,
  projectFilesRoute,
  treeFilesRoute,
  projectReleasesRoute,
  treeReleasesRoute,
  projectSettingsRoute,
  treeSettingsRoute,
  treeDetailRoute,
  treeBranchRoute,
  treeLeafRoute,
  infrastructureRoute,
  infrastructureTabRoute,
  appsRoute,
  appCatalogueRoute,
  appNewRoute,
  appRoute,
  appTabRoute,
  machinesRoute,
  machineAddRoute,
  machineRentRoute,
  machineRoute,
  machineTabRoute,
  modelsRoute,
  modelRunRoute,
  modelRunOnRoute,
  runningRedirect,
  monitoringRedirect,
  monitoringDetailRedirect,
  temporalRoute,
  engineRedirect,
  evalsRedirect,
  memoriesRedirect,
  treeTypesRedirect,
  studioRoute,
  studioAgentsRoute,
  studioAgentRoute,
  studioAgentPartRoute,
  studioToolsRoute,
  studioToolRoute,
  studioMcpServersRoute,
  studioMcpServerRoute,
  studioMcpServerPartRoute,
  studioDependenciesRoute,
  studioDependencyRoute,
  studioToolPartRoute,
  studioProceduresRoute,
  studioProcedureRoute,
  studioTreeTypesRoute,
  studioTreeTypeRoute,
  studioTreeTypePartRoute,
  studioProcedurePartRoute,
  studioExtensionsRoute,
  oldProcedureRedirect,
  settingsRoute,
  settingsSectionRoute,
  groveRedirect,
  treesRedirect,
  boardRedirect,
]);

export function createProvisioningRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history: history ?? createHashHistory(),
  });
}

export const router = createProvisioningRouter();

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
