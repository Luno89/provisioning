import {
  createRootRoute,
  createRoute,
  createRouter,
  createHashHistory,
  Navigate,
  type RouterHistory,
} from '@tanstack/react-router';
import { RootLayout } from './RootLayout';
import { ActivityRoute, AgentsExtensionsRoute, AgentsRoute, AppCatalogueRoute, AppNewRoute, AppRoute, AppsRoute, HomeRoute, LandingRoute, MachineAddRoute, MachineRentRoute, MachineRoute, MachinesRoute, ModelRunRoute, ProjectsRoute, SettingsRoute } from './ShellRoutes';
import { ChatPage } from '../features/engine';
import { ProcedureExplorer } from '../features/engine';
import { AgentExplorer } from '../features/engine';
import { ToolExplorer } from '../features/engine';
import { McpServerExplorer } from '../features/engine';
import { DependencyExplorer } from '../features/engine';
import { ModelsPage } from '../features/models';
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
  component: LandingRoute,
});

export const joinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/join',
  component: LandingRoute,
});

export const projectsOnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects-on',
  component: LandingRoute,
});

export const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/home', component: HomeRoute });
export const activityRoute = createRoute({ getParentRoute: () => rootRoute, path: '/activity', component: ActivityRoute });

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
export const rootHealthRoute = createRoute({ getParentRoute: () => rootRoute, path: '/monitoring', component: LandingRoute });

export const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agents',
  component: AgentsRoute,
});

export const studioAgentsRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: '/',
  component: AgentExplorer,
});

export const studioAgentRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'agent/$slug',
  component: AgentExplorer,
});

export const studioAgentPartRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'agent/$slug/$part',
  component: AgentExplorer,
});

export const studioToolPartRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'tools/$name/$part',
  component: ToolExplorer,
});

export const studioToolsRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'tools',
  component: ToolExplorer,
});

export const studioToolRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'tools/$name',
  component: ToolExplorer,
});

export const studioMcpServersRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'mcp-servers',
  component: McpServerExplorer,
});

export const studioMcpServerRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'mcp-servers/$id',
  component: McpServerExplorer,
});

export const studioMcpServerPartRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'mcp-servers/$id/$part',
  component: McpServerExplorer,
});

export const studioDependenciesRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'dependencies',
  component: DependencyExplorer,
});

export const studioDependencyRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'dependencies/$name',
  component: DependencyExplorer,
});

export const studioProceduresRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'procedures',
  component: ProcedureExplorer,
});

export const studioProcedureRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'procedures/$procedureId',
  component: ProcedureExplorer,
});

export const studioTreeTypesRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'project-types',
  component: TreeTypes,
});

export const studioTreeTypeRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'project-types/$typeId',
  component: TreeTypes,
});

export const studioTreeTypePartRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'project-types/$typeId/$part',
  component: TreeTypes,
});

export const studioProcedurePartRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'procedures/$procedureId/$part',
  component: ProcedureExplorer,
});

export const studioExtensionsRoute = createRoute({
  getParentRoute: () => agentsRoute,
  path: 'extensions',
  component: AgentsExtensionsRoute,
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
  homeRoute,
  activityRoute,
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
  rootHealthRoute,
  agentsRoute.addChildren([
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
  ]),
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
