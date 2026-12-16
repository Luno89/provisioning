import { servedWindowsOverHttp } from '../services/served-windows.js';
import { chatTemplatesOverHttp } from '../services/ChatTemplates.js';
import { imageParserProbeOnCluster } from '../services/ImageParserProbe.js';
import { ToolCallParsers } from '../services/ToolCallParsers.js';
import { type SecretKey, type Database, type DependencyReporter, type ClusterSettings, type RoleConfig } from '../../platform/index.js';
import {
  BuilderService, ClusterService, AppService, sharedClusterProxy, clusterAccessFrom, savedHuggingFaceTokenOf, type ClusterAccess, type InfrastructureService,
} from '../../infrastructure/index.js';
import { ModelService } from '../services/ModelService.js';
import type { EndpointRules } from '../lib/endpoint-url-safety.js';

export interface ModelServicePlace {
  db: Database;
  dataKey: SecretKey;
  role: RoleConfig;
  clusters: ClusterSettings;
  infra: InfrastructureService;
  dependencies: DependencyReporter;
  endpointRules: EndpointRules;
}

export function createModelService(place: ModelServicePlace): ModelService {
  const { db, dataKey, role, infra } = place;
  const builder = new BuilderService(db, infra);
  const access = clusterAccessFrom(place.clusters, { role: role.role, clusters: db.infrastructure, dataKey });
  access.reportTo(place.dependencies);
  const clusters = new ClusterService(db, access, { instanceOwnerId: role.instance?.ownerId });
  const apps = new AppService(db, infra, clusters, builder);
  const proxy = sharedClusterProxy(access);
  return new ModelService(db, apps, clusters, proxy, servedWindowsOverHttp(), dataKey, place.endpointRules);
}

export interface ToolCallParsersPlace {
  db: Pick<Database, 'models' | 'accounts'>;
  dataKey: SecretKey;
  huggingFaceUrl: string;
  dependencies: DependencyReporter;
  clusterAccess: Pick<ClusterAccess, 'kubectl'>;
  probeClusterId: string | undefined;
}

export function createToolCallParsers(place: ToolCallParsersPlace): ToolCallParsers {
  const { db, dataKey, huggingFaceUrl, dependencies, clusterAccess, probeClusterId } = place;
  return new ToolCallParsers({
    store: db.models,
    templates: chatTemplatesOverHttp(huggingFaceUrl, { reporter: dependencies }),
    savedToken: savedHuggingFaceTokenOf(db.accounts, dataKey),
    ...(probeClusterId ? { probeImage: imageParserProbeOnCluster({ kubectl: (argv) => clusterAccess.kubectl(probeClusterId, argv) }) } : {}),
  });
}
