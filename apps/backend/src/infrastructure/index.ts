export { destroyAppArgs, destroyAppWorkflowId } from './lib/app-destroy.js';
export type { DestroyAppArgs, MachineOfCluster } from './lib/app-destroy.js';
export { appSsoOf } from './lib/app-sso.js';
export type { AppSsoDescriptor, AppSsoMode } from './lib/app-sso.js';
export { buildAppEnv, envSettingsOf, modelHfToken } from './lib/app-env.js';
export { IMAGE_CACHES, imageMirrorsOnThisComputer } from './lib/image-caches.js';
export { deployRequestFrom, namespaceOf, platformNamespaceProblem, podLogTarget, removeNamespace } from './lib/app-namespace.js';
export { nextcloudBeforeRoot } from './lib/nextcloud-before-root.js';
export { markerFromRouteBefore, standInGone } from './lib/exposed-ingress.js';
export type { DeployRequest } from './lib/deploy-request.js';
export { explainSpecProblems, validateSpec } from './lib/app-spec-validate.js';
export { deployedSpecOf, renderApp, seedAppSpecs, seedConstructBackedTypes, specSecrets, visibleAppSpecs } from './lib/app-spec.js';
export type { AppSpec, KnownAppSecrets, RenderedApp } from './lib/app-spec.js';
export { appVolumesOf, claimChangeRefusal, claimsByNamespace, disksLeftOut, sizesToApply, storageChangeRefusal, volumesMade } from './lib/app-volumes.js';
export type { AppVolume, HeldClaim, HeldClaims } from './lib/app-volumes.js';
export { bindingFiles, resolveBindings } from './lib/binding-resolve.js';
export type { ResolvedBinding } from './lib/binding-resolve.js';
export { seedBindingTypes } from './lib/binding-type-seeds.js';
export type { ClusterCapacity } from './lib/cluster-capacity.js';
export { poolClusterId } from './lib/cluster-name.js';
export { ROOT_CLUSTER_ID, appServiceType, koalaPlace, koalasClusterId, machineToStart, ownReach, placedOnPool, placeOf, serviceAccountFrom, serviceAccountKubeconfig, startedMachine } from './lib/cluster-places.js';
export type { ClusterPlace, HandOver, Here, Reach, ServiceAccount, WhyUnreachable } from './lib/cluster-places.js';
export { PLATFORM_NAMESPACES } from './lib/cluster-workloads.js';
export { declareDependency } from './lib/declare-dependency.js';
export { AppStackUnknown, appStackName, appStackOf, deploymentIdFor, NO_STACK_ID } from './lib/deployment-id.js';
export {
  caddyEnvLines, certificateProblems, challengeLeftovers, challengeNameIn, checkWildcardIn, issueCheckCaddyfile, issueCheckTlsSnippet,
  secretValuesIn, STAGING_CA, zoneChanges,
} from './lib/dns-issue-check.js';
export { caddyDnsEnv, credentialEnvOf, credentialsFromEnv, dnsProviderNamed, rootCaddyImage } from './lib/dns-providers.js';
export { egressReachProblem, validateLocalEgressRules } from './lib/egress-rules.js';
export { GITAPP_PULL_SECRET, gitappPullSecretArgs } from './lib/gitapp-pull.js';
export { parseQuantity, planHostMemory, unsizedModel } from './lib/host-memory-plan.js';
export type { HostMemoryPlan } from './lib/host-memory-plan.js';
export { getHfModelSize, reportHuggingFaceTo } from './lib/huggingface.js';
export { infisicalSettingsFrom } from './lib/infisical-settings.js';
export type { InfisicalSettings } from './lib/infisical-settings.js';
export { cleanKubeconfig } from './lib/kubeconfig-clean.js';
export { dkimValue, mailByHand, mailRecords } from './lib/mail-dns.js';
export { isValidImageTag } from './lib/registry-tags.js';
export { missingFromEnvFile, signInSecretsOf } from './lib/root-sign-in.js';
export { workTitle, type RunningRecords } from './lib/running.js';
export { bindingProjection, bindingSecretName } from './lib/service-binding.js';
export type { ProjectedBinding } from './lib/service-binding.js';
export { existingOnCluster, orphanedIngressWebhook, PLATFORM_KINDS, PLATFORM_PLAN, platformSecretManifests, platformStackEnv, platformStackName, secretStamp } from './lib/platform-provision.js';
export type { PlatformService as PlatformServicePlan, SecretSource, SecretValues } from './lib/platform-provision.js';
export { heardPatch, openedRecord, pieceHeard, pieceResultOf, pieceProgress, piecesFor, progressSince, provisionedFor, provisioningView, provisionPieceWorkflowId, provisionRunId, provisionWorkflowId, recordedOn, rootReportOf, runEnded, setUpProgress, startDecision } from './lib/provisioning.js';
export type { HeardPatch, PieceChange, Provisioned, Provisioner, ProvisioningRecord, ProvisioningRecords, ProvisionPieceInput, ProvisionPieceResult, ProvisionRunInput, Recorded, StartDecision } from './lib/provisioning.js';
export { serviceNameFor, usableServiceName } from './lib/service-name.js';
export { bootstrapScript, KOALA_REPOSITORY, READY_MARK, redacted, setupCodeFrom } from './lib/server-orders.js';
export type { OrderStart, ServerOrder, ServerOrderState } from './lib/server-orders.js';
export { generateSshKeypair } from './lib/ssh-keypair.js';
export { ovhSubsidiaryOf, vpsCatalogAdapters } from './lib/vps-catalog/adapters.js';
export { serveHealth } from './lib/worker-health.js';
export { ALREADY_HERE, HUGGING_FACE, HUGGING_FACE_NOT_REACHED, judgedDownload, MODEL_DOWNLOADS, modelDownloadJob, modelJobName } from './lib/model-download-job.js';
export { heardDownload, STALLED_REPORTS, worthTelling, type DownloadHeard } from './lib/download-progress.js';
export { deploymentsOfPods, loadProgressWords, STOPPED_SO, MODEL_SERVERS, neverRecovers, phaseWords, radianceLoadProgress, serverCrash, serverPhase, withoutStartingProbes, type ServerCrash } from './lib/model-server-start.js';
export { pythonReach, reportedError, reportedIn, type Reported } from './lib/python-reach.js';
export {
  defaultModelImageOf, modelImageOf, PINNED_IMAGE_TOOL_PARSERS, PINNED_MODEL_IMAGES,
  RADIANCE_IMAGE, TABBYAPI_IMAGE, VLLM_IMAGE, VLLM_ROCM_IMAGE, VLLM_VERSION,
  type ModelApp, type ModelServerAppType, type PinnedImageToolParserSpec,
} from './lib/model-images.js';
export { advertisedGpus, GPU_PLUGINS, gpuAskOf, gpuChangeRefusal, gpuDeployRefusal, gpuPluginState, gpuWantsOf, runtimeRefused } from './lib/cluster-gpus.js';
export type { GpuAsk, GpuDecision, GpuPlace, GpuWant } from './lib/cluster-gpus.js';
export { reportedGpus, type ReportedGpus } from './services/gpu-report.js';
export { bindingTypesRouter } from './routes/binding-types.js';
export { clusterAccessRouter } from './routes/cluster-access.js';
export { egressRouter } from './routes/egress.js';
export { AccessService } from './services/AccessService.js';
export { deployProjectBuild, planAppDeploy, type DeployPlan } from './services/AppDeploy.js';
export { AppJobs } from './services/AppJobs.js';
export { waitingOn, withoutAsk } from './lib/app-jobs.js';
export { AppExposureService, PLACED_AT_NEXT_START } from './services/AppExposureService.js';
export type { InstanceEdge } from './services/AppExposureService.js';
export { AppService } from './services/AppService.js';
export { BuilderService } from './services/BuilderService.js';
export { BUILD_TOKENS_MIGRATION, cleanUpBuildTokens, pullSecretWriter } from './services/build-token-cleanup.js';
export { MEMORY_INDEX_APPS_MIGRATION, removeMemoryIndexApps } from './services/memory-index-apps.js';
export { PodLogTails, podLogRoom } from './services/PodLogTails.js';
export { ProvisionAsks, Provisioning } from './services/Provisioning.js';
export { KOALA_INSTANCE_PART_OF, KOALA_SETUP_COMPONENTS, koalaRolledOut, koalaRolloutResources } from './lib/koala-rollout.js';
export { koalaRolloutWaitFor, setupCpuFor } from './wiring/provisioning.js';
export type { ProvisionAsksDeps, ProvisioningDeps, ProvisionRoot, ProvisionRuns, RootAnswer } from './services/Provisioning.js';
export { NO_CLUSTER_OF_ITS_OWN, SetUpPieces } from './services/SetUpPieces.js';
export type { SetUpPiecesOf, WhenPieceUp } from './services/SetUpPieces.js';
export type { PodLogTailsDeps, PodToTail } from './services/PodLogTails.js';
export { ClusterAccess, ClusterUnreachable, clusterAccessFrom, clusterAccessOfKubeconfig, ownClusterAnswers, rootClusterAnswers, runnersByRecord } from './services/ClusterAccess.js';
export type { ClusterAccessDeps, ClusterAccessFrom, RecordRunners, Target } from './services/ClusterAccess.js';
export { sharedClusterProxy } from './services/ClusterProxyService.js';
export { appServiceHttp, execInAppPods, type ServiceHttp } from './services/app-pods-exec.js';
export type { ClusterProxyService } from './services/ClusterProxyService.js';
export { ClusterService } from './services/ClusterService.js';
export { CredentialService } from './services/CredentialService.js';
export { issueWithCaddy } from './services/dns/CaddyIssueCheck.js';
export { DnsProviders } from './services/dns/DnsProviders.js';
export { EgressProxyService } from './services/EgressProxyService.js';
export { EgressService } from './services/EgressService.js';
export { GitModuleService } from './services/GitModuleService.js';
export { HeadscaleService } from './services/HeadscaleService.js';
export { savedHuggingFaceTokenOf } from './services/hugging-face-token.js';
export { InfisicalService } from './services/InfisicalService.js';
export type { InfisicalAt } from './services/InfisicalService.js';
export { InfrastructureService, terraformPlacesFor } from './services/InfrastructureService.js';
export { StateLocks } from './services/StateLocks.js';
export type { ExecuteOptions, TerraformPlaces } from './services/InfrastructureService.js';
export { RegistryService } from './services/RegistryService.js';
export { ServerOrderProblem, ServerOrderService, type BootstrapSsh } from './services/ServerOrderService.js';
export { BackupTargets } from './services/backup/BackupTargets.js';
export { backupEndpointsOf } from './lib/backup-targets.js';
export { readOverSsh, runScriptOverSsh, sshAnswers } from './services/ssh-session.js';
export { StorageAdapter } from './services/StorageAdapter.js';
export { DEPLOYMENT_UPDATED, tellDeploymentChanged } from './services/deployment-told.js';
export type { GroveRunStatus, TemporalBridge } from './services/TemporalBridge.js';
export { WorkerRestart } from './services/WorkerRestart.js';
export { KoalaPods } from './services/KoalaPods.js';
export { VpsCatalogService } from './services/VpsCatalogService.js';
export type { WorkFailureService } from './services/WorkFailureService.js';
export { default as WorkerService } from './services/WorkerService.js';
export type { DeploymentHealth, InfrastructureStore, ProvisioningOpened, ProvisioningPatch } from './store.js';
export { pushOpenWebUiWebSearchConfig } from './wiring/openwebui-admin.js';
export {
  BUILT_IN_APP_SIGN_IN, builtInSignInOf, DEFAULT_DELIVERY_REGISTRY, envDeliveryAdapter, execDeliveryAdapter,
  fileDeliveryAdapter, isBuiltInPkceExempt, appRoleClaimNames, appRoleClaims, appRolesOf, renderSignInBundle,
  koalaSetsUp, signInClientOf, signInSummaryOf, validateAppSignIn, backChannelPathOf, moduleScriptOf,
} from './lib/sign-in-spec.js';
export type {
  AccountCommand, AppAccounts, AppApi, AppApiSetUp, BackChannelLogout, AppRoles, AfterReadyApiStep, AfterReadyExecStep, AfterReadyStep, AppSignIn, Delivery, DeliveryFileFormat, DeliveryRegistry,
  LogoutConfig, OidcNeeds, PodContribution, SignInBundle, SignInKoalaSetsUp, SignInDelivery, SignInSummary, SignInValueKey, SignInValues,
} from './lib/sign-in-spec.js';
export { carriesSignIn, needsNothingInThePod } from './lib/sign-in-carried.js';
export { SERVING_KINDS, servingOf, type Serving } from './lib/app-serving.js';
