import { TypedTag } from '../AppDeployWizard/TypedTag';
import { useState, useRef, useEffect } from 'react';
import { Activity, AlertTriangle, Box, Check, Cpu, Database, ExternalLink, FileText, Gauge, HardDrive, Layers, Loader2, Puzzle, RefreshCw, Server, Settings, Shield, Terminal, Trash2, X, Zap } from 'lucide-react';
import { AppSignInReveal } from './AppSignInReveal';
import { AppAccessPanel } from './AppAccessPanel';
import { signsIn } from '../../lib/app-sign-in';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useDeploymentPods, useHelmStatus, useDiagnostics,
  useAvailableModules, useResourcePlan, useInitialLogs, deploymentKeys, useAppCatalogue,
  exposeDeployment, unexposeDeployment, setDeploymentModules, patchDeploymentConfig, setExposurePath, type ExposureMode,
} from '../../api/deployments';
import { useTabbyImageTags } from '../../../models';
import { useLogSocket } from '../../../platform';
import { useCan, useShellStore } from '../../../platform';
import { AppPeople } from '../../../projects';
import type { Deployment } from '../../types/deployment';
import type { Cluster } from '../../types/cluster';
import { AnsiText } from '../../../../shared/components/AnsiText';
import GameServerSettings from '../GameServerSettings';
import { AppHealth } from '../../../monitoring';
import { ClusterHealth } from '../../../monitoring';
import { NO_WEB_UI_APP_TYPES } from '../../lib/app-ui';
import { getVolumeDescription, refusedResizeText, sizesTyped } from '../../lib/app-volumes';
import { safeHref } from '../../../../shared/lib/safe-href';
import { nothingRead, unreadOf } from '../../../../shared/lib/unread';
import ReadFailed from '../../../../shared/components/ReadFailed';
import { configInputsOf } from '../../lib/app-config-inputs';
import { recognitionPicks, recognitionSaid } from '../../lib/photo-recognition';
import { errorMessage } from '../../../../api/client';
import { toolCallingBlocks } from '../../lib/vllm-tool-calling';
import { useVllmToolCalling } from '../../hooks/useVllmToolCalling';
import { VllmToolCalling } from '../VllmToolCalling';
import { ModelStartupPanel } from '../ModelStartupPanel';

export type LogTab = 'general' | 'health' | 'provision' | 'helm' | 'app' | 'diagnostics' | 'modules' | 'storage';

export interface AppDashboardProps {
  target: { type: 'cluster' | 'app'; id: string };
  deployment: Deployment | null;
  deployments: Deployment[];
  clusters: Cluster[];
  cluster: Cluster | null;
  onClose: () => void;
  initialTab?: LogTab;
}

export default function AppDashboard({
  target, deployment: currentDeployment, deployments, clusters, onClose,
  initialTab = 'general',
}: AppDashboardProps) {
  const qc = useQueryClient();
  const queryClient = qc;
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const showLogModal = target;

  const [logTab, setLogTab] = useState<LogTab>(initialTab);
  const [selectedPod, setSelectedPod] = useState<string | null>(null);
  const [socketLogs, setSocketLogs] = useState('');
  const [kubeLogs, setKubeLogs] = useState('');
  const [lastLogAt, setLastLogAt] = useState<number | null>(null);
  const [storageInputs, setStorageInputs] = useState<Record<string, string>>({});
  const [exposurePathInput, setExposurePathInput] = useState('');

  const setConfirmDestroy = useShellStore((s) => s.setConfirmDestroy);
  const can = useCan();

  const isApp = showLogModal.type === 'app';

  const { pods, namespace, checkedAt: podsCheckedAt, unread: podsUnread } = useDeploymentPods(
    showLogModal.id, isApp && logTab === 'app',
  );
  const helmRead = useHelmStatus(showLogModal.id, isApp && logTab === 'helm');
  const helmStatus = helmRead.data;
  const diagnosticsRead = useDiagnostics(showLogModal.id, isApp && logTab === 'diagnostics');
  const diagnostics = diagnosticsRead.data;
  const modulesRead = useAvailableModules(
    currentDeployment?.appType, logTab === 'modules' && !!currentDeployment,
  );
  const availableModules = modulesRead.data ?? [];
  const loadingModules = modulesRead.isLoading;
  const modulesUnread = unreadOf({ modules: modulesRead });
  const resourcePlanRead = useResourcePlan(currentDeployment);
  const resourcePlan = resourcePlanRead.data;
  const resourcePlanUnread = unreadOf({ 'memory plan': resourcePlanRead });
  const catalogueRead = useAppCatalogue();
  const catalogue = catalogueRead.data ?? [];
  const catalogueUnread = unreadOf({ 'app catalogue': catalogueRead });
  const hasDatabaseFor = (appType: string | undefined) =>
    Boolean(catalogue.find((c) => c.id === (appType || 'odoo'))?.uiDefaults?.hasDatabase);
  const pinnedBuildOf = (appType: string | undefined) => catalogue.find((c) => c.id === appType)?.uiDefaults?.pinned;
  const tabbyToolFormats = catalogue.find((c) => c.id === 'tabbyapi')?.uiDefaults?.toolFormats ?? [];
  const { options: tabbyImageTagOptions, loading: loadingTabbyImageTags, unread: tabbyTagsUnread, stale: tabbyTagsStale, cachedUnread: tabbyCachedUnread } = useTabbyImageTags(
    currentDeployment?.appType === 'tabbyapi',
  );

  const initialLogsRead = useInitialLogs(
    showLogModal,
    logTab === 'provision'
      || (isApp && currentDeployment?.status === 'failed' && logTab === 'general'),
  );
  const initialLogs = initialLogsRead.data;
  const logUnread = logTab === 'provision' ? unreadOf({ 'provisioning logs': initialLogsRead })
    : logTab === 'helm' ? unreadOf({ release: helmRead })
    : logTab === 'diagnostics' ? unreadOf({ diagnostics: diagnosticsRead })
    : undefined;

  useLogSocket({
    room: showLogModal.id,
    onChunk: (chunk) => setSocketLogs((prev) => prev + chunk),
    onReconnect: () => setSocketLogs(''),
  });

  const tailing = isApp && logTab === 'app' && selectedPod && namespace;
  useLogSocket({
    room: tailing ? showLogModal.id : null,
    event: 'kube-log',
    join: tailing
      ? { emit: 'tail-pod', payload: { resourceId: showLogModal.id, podName: selectedPod, namespace } }
      : undefined,
    onChunk: (chunk) => { setKubeLogs((prev) => prev + chunk); setLastLogAt(Date.now()); },
    onReconnect: () => { setKubeLogs(''); setLastLogAt(null); },
  });

  useEffect(() => {
    if (showLogModal.type === 'app' && logTab === 'app' && pods.length > 0) {
      const exists = pods.some((p) => p?.metadata?.name === selectedPod);
      if (!selectedPod || !exists) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setSelectedPod(pods[0]?.metadata?.name ?? null);
        setKubeLogs('');
        setLastLogAt(null);
      }
    }
  }, [showLogModal, logTab, pods, selectedPod]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (currentDeployment) setExposurePathInput(currentDeployment.exposurePath || '');
  }, [currentDeployment?.id]);

  useEffect(() => {
    if (logTab === 'diagnostics') return;
    if (logEndRef.current) logEndRef.current.scrollIntoView({ behavior: 'smooth' });
  }, [socketLogs, kubeLogs, helmStatus, diagnostics, logTab]);

  const invalidate = () => qc.invalidateQueries({ queryKey: deploymentKeys.all });

  const exposeApp = useMutation({
    mutationFn: ({ id, mode }: { id: string; mode: ExposureMode }) => exposeDeployment(id, mode),
    onSuccess: invalidate,
  });
  const unexposeApp = useMutation({
    mutationFn: ({ id, mode }: { id: string; mode: ExposureMode }) => unexposeDeployment(id, mode),
    onSuccess: invalidate,
  });

  const [configInputs, setConfigInputs] = useState(() => configInputsOf(currentDeployment));
  const [configSeededFor, setConfigSeededFor] = useState(currentDeployment?.id);
  if (configSeededFor !== currentDeployment?.id) {
    setConfigSeededFor(currentDeployment?.id);
    setConfigInputs(configInputsOf(currentDeployment));
  }
  const itsCluster = clusters.find((c) => c.id === currentDeployment?.clusterId);
  const recognition = currentDeployment?.appType === 'immich' && itsCluster ? recognitionPicks(itsCluster, configInputs.immichGpu) : undefined;
  const vllmVendor: 'amd' | 'nvidia' | undefined = currentDeployment?.vllmGpuVendor === 'amd' || currentDeployment?.vllmGpuVendor === 'nvidia' ? currentDeployment.vllmGpuVendor : undefined;
  const vllmParserScope = {
    appType: 'vllm' as const,
    ...(vllmVendor ? { vendor: vllmVendor } : {}),
    ...(typeof currentDeployment?.webTag === 'string' && currentDeployment.webTag ? { webTag: currentDeployment.webTag } : {}),
  };
  const vllmToolCallingState = useVllmToolCalling(configInputs.vllmModel, configInputs.vllmToolCallingEnabled && currentDeployment?.appType === 'vllm', configInputs.vllmToolCallParser, configInputs.vllmHfToken, vllmParserScope);
  const vllmToolCalling = vllmToolCallingState.calling;
  const [gameSettings, setGameSettings] = useState<Record<string, string>>({});

  const updateAppModules = useMutation({
    mutationFn: ({ id, modules }: { id: string; modules: string[] }) => setDeploymentModules(id, modules),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['deployments'] });
      setLogTab('provision');
    }
  });

  const updateAppConfig = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => patchDeploymentConfig(id, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['deployments'] });
      setLogTab('provision');
    }
  });

  const updateExposurePath = useMutation({
    mutationFn: ({ id, path }: { id: string, path: string }) => setExposurePath(id, path),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['deployments'] });
    }
  });

  return (

    <div className="fixed inset-0 bg-black/70 backdrop-blur-md flex items-center justify-center p-6 z-50">
      <div className="bg-slate-800 border border-slate-700 rounded-2xl p-8 w-full max-w-6xl h-[85vh] flex flex-col shadow-2xl animate-in zoom-in-95 duration-300">
        <div className="flex justify-between items-start mb-6">
          <div className="space-y-2 flex-1">
            <h3 className="text-2xl font-bold flex items-center gap-3">
              <FileText className="text-blue-500" />
              {showLogModal.type === 'app' ? `${currentDeployment?.name || 'Application'} Dashboard` : 'Execution Tracing'}
            </h3>
            {showLogModal.type === 'app' && currentDeployment && signsIn(currentDeployment.appType) && (
              <div className="flex flex-wrap items-start gap-2"><AppSignInReveal deploymentId={currentDeployment.id} /></div>
            )}
            {showLogModal.type === 'app' && catalogueUnread && <ReadFailed unread={catalogueUnread} />}
            <div className="flex gap-4 border-b border-slate-700">
              {showLogModal.type === 'app' ? (
                <>
                  <button onClick={() => setLogTab('general')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'general' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Server size={14} /> General</button>
                  <button onClick={() => setLogTab('health')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'health' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Gauge size={14} /> Health</button>
                  <button onClick={() => setLogTab('provision')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'provision' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Terminal size={14} /> Provisioning</button>
                  <button onClick={() => setLogTab('app')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'app' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Cpu size={14} /> Container Logs</button>
                  <button onClick={() => setLogTab('helm')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'helm' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Layers size={14} /> Helm Status</button>
                  <button onClick={() => setLogTab('diagnostics')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'diagnostics' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><AlertTriangle size={14} /> Diagnostics</button>
                  <button onClick={() => setLogTab('modules')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'modules' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Puzzle size={14} /> Modules</button>
                  <button onClick={() => setLogTab('storage')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'storage' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Settings size={14} /> Config</button>
                </>
              ) : (
                <>
                <button onClick={() => setLogTab('provision')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'provision' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Terminal size={14} /> Infrastructure</button>
                <button onClick={() => setLogTab('health')} className={`pb-2 px-1 text-sm font-bold transition-all flex items-center gap-1.5 ${logTab === 'health' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-300'}`}><Gauge size={14} /> Health</button>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            {showLogModal.type === 'app' && (
              <button
                onClick={() => {
                  setConfirmDestroy({
                    type: 'app',
                    id: showLogModal.id,
                    name: currentDeployment?.name || 'this app',
                    isAbort: currentDeployment?.status === 'deploying',
                  });
                }}
                className="px-4 py-2 bg-slate-700/50 hover:bg-red-600 border border-slate-600 hover:border-red-500 text-slate-300 hover:text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5"
              >
                <Trash2 size={14} /> Destroy
              </button>
            )}
            <button onClick={() => {onClose(); setSelectedPod(null);}} aria-label="Close dashboard" className="text-slate-400 hover:text-white"><X size={24} /></button>
          </div>
        </div>
        <div className="flex-1 flex gap-6 min-h-0">
           {logTab === 'health' && (
             <div className="flex-1 min-h-0 overflow-y-auto">
               {showLogModal.type === 'app' ? <AppHealth deploymentId={showLogModal.id} /> : <ClusterHealth clusterId={showLogModal.id} />}
             </div>
           )}
           {showLogModal.type === 'app' && logTab === 'app' && (
             <div className="w-64 bg-slate-900/50 rounded-xl border border-slate-700 p-4 overflow-y-auto">
                <div className="flex items-center justify-between mb-4">
                  <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-2"><Cpu size={12} /> Active Pods</div>
                  {podsCheckedAt ? <span className="text-[9px] text-slate-600" title="Last time the pod list was refreshed">checked {new Date(podsCheckedAt).toLocaleTimeString()}</span> : null}
                </div>
                <div className="space-y-2">
                   {podsUnread && <ReadFailed unread={podsUnread} />}
                   {nothingRead(podsUnread) ? null : pods.length > 0 ? pods.map((p, i) => (
                     <button key={p?.metadata?.name ?? `pod-${i}`} onClick={() => {setSelectedPod(p.metadata?.name ?? null); setKubeLogs(''); setLastLogAt(null);}} className={`w-full text-left p-3 rounded-lg text-xs transition-all border ${selectedPod === p?.metadata?.name ? 'bg-blue-600/20 border-blue-500 text-blue-100' : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-500'}`}>
                       <div className="font-bold truncate">{p?.metadata?.name || 'Unknown'}</div>
                       <div className="flex items-center gap-1.5 mt-1 opacity-70"><div className={`w-1.5 h-1.5 rounded-full ${p?.status?.phase === 'Running' ? 'bg-green-500' : 'bg-yellow-500'}`}></div>{p?.status?.phase || 'Pending'}</div>
                     </button>
                   )) : <div className="text-[10px] text-slate-600 italic text-center py-4">No pods detected.</div>}
                </div>
             </div>
           )}
           {logTab === 'modules' && currentDeployment && (
             <div className="flex-1 flex flex-col min-h-0">
                <div className="flex justify-between items-center mb-6">
                    <div><h4 className="text-xl font-bold">Module Marketplace</h4><p className="text-slate-400 text-xs">Manage custom addons for this instance.</p></div>
                    <button disabled={updateAppModules.isPending} onClick={() => updateAppModules.mutate({ id: currentDeployment.id, modules: currentDeployment.modules ?? [] })} className="bg-blue-600 hover:bg-blue-500 text-white px-6 py-2 rounded-xl text-sm font-bold flex items-center gap-2 transition-all">{updateAppModules.isPending ? <Loader2 size={16} className="animate-spin" /> : <><Check size={16} /> Apply Changes</>}</button>
                </div>
                {modulesUnread && <ReadFailed unread={modulesUnread} />}
                {loadingModules ? (
                  <div className="flex-1 flex items-center justify-center"><Loader2 className="animate-spin text-slate-600" size={32} /></div>
                ) : nothingRead(modulesUnread) ? null : (
                  <div className="grid grid-cols-2 gap-4 overflow-y-auto pr-2 custom-scrollbar">
                     {availableModules.map((mod) => {
                       const isEnabled = currentDeployment.modules?.includes(mod.id);
                       return (
                         <button key={mod.id} onClick={() => {
                           const current = currentDeployment.modules || [];
                           const next = isEnabled ? current.filter((id: string) => id !== mod.id) : [...current, mod.id];
                           queryClient.setQueryData(['deployments'], (prev: Deployment[] | undefined) => (prev ?? []).map((d) => d.id === currentDeployment.id ? { ...d, modules: next } : d));
                         }} className={`p-6 rounded-2xl border-2 text-left transition-all ${isEnabled ? 'border-green-500 bg-green-500/5' : 'border-slate-700 bg-slate-900/50 hover:border-slate-500'}`}>
                           <div className="flex justify-between items-start mb-4">
                              <div className={`p-3 rounded-xl ${isEnabled ? 'bg-green-500/20 text-green-500' : 'bg-slate-800 text-slate-400'}`}><Puzzle size={24} /></div>
                              <div className={`text-[10px] font-black uppercase px-2 py-1 rounded-md ${isEnabled ? 'bg-green-500 text-white' : 'bg-slate-800 text-slate-500'}`}>{isEnabled ? 'Enabled' : 'Disabled'}</div>
                           </div>
                           <div className="font-bold text-lg mb-1">{mod.name}</div>
                           <div className="text-xs text-slate-400 line-clamp-2 leading-relaxed">{mod.summary || mod.description}</div>
                           <div className="mt-4 pt-4 border-t border-slate-800/50 flex justify-between items-center text-[10px] font-bold text-slate-500"><span>By {mod.author}</span><span>v{mod.version}</span></div>
                         </button>
                       );
                     })}
                  </div>
                )}
             </div>
           )}
           {logTab === 'storage' && currentDeployment && (
              <div className="flex-1 flex flex-col gap-8 overflow-y-auto pr-2 custom-scrollbar min-h-0">
                 <div className="flex justify-between items-center">
                     <div>
                       <h4 className="text-xl font-bold">Application Configuration</h4>
                       <p className="text-slate-400 text-xs">Edit storage sizing and app-specific settings below, then save to re-apply the deployment and restart it.</p>
                     </div>
                     <button
                       disabled={updateAppConfig.isPending || (currentDeployment.status !== 'running' && currentDeployment.status !== 'failed') || (currentDeployment.appType === 'vllm' && toolCallingBlocks(vllmToolCalling))}
                       onClick={() => {
                         const appType = currentDeployment.appType || 'odoo';
                         const patch: Record<string, unknown> = { storage: sizesTyped(storageInputs) };
                         if (NO_WEB_UI_APP_TYPES.has(appType)) {
                           const stored = currentDeployment.appSettings || {};
                           const dirty: Record<string, string> = {};
                           for (const [k, v] of Object.entries(gameSettings)) if (stored[k] !== v) dirty[k] = v;
                           if (Object.keys(dirty).length > 0) patch.appSettings = dirty;
                         }
                         if (appType === 'immich') patch.immichGpu = configInputs.immichGpu;
                         if (appType === 'vllm') {
                           patch.vllmModel = configInputs.vllmModel;
                           patch.vllmGpuCount = parseInt(configInputs.vllmGpuCount) || 0;
                           patch.vllmGpuVendor = configInputs.vllmGpuVendor;
                           if (configInputs.vllmHfToken) patch.vllmHfToken = configInputs.vllmHfToken;
                           if (configInputs.vllmMaxModelLen) patch.vllmMaxModelLen = parseInt(configInputs.vllmMaxModelLen);
                           if (configInputs.vllmGpuMemUtil) patch.vllmGpuMemUtil = parseFloat(configInputs.vllmGpuMemUtil);
                           patch.vllmExtraArgs = configInputs.vllmExtraArgs;
                           patch.vllmToolCallingEnabled = configInputs.vllmToolCallingEnabled;
                           if (configInputs.vllmToolCallingEnabled) patch.vllmToolCallParser = configInputs.vllmToolCallParser;
                           if (configInputs.vllmServedModelName) patch.vllmServedModelName = configInputs.vllmServedModelName;
                           if (configInputs.vllmMaxNumSeqs) patch.vllmMaxNumSeqs = parseInt(configInputs.vllmMaxNumSeqs);
                           if (configInputs.vllmDtype) patch.vllmDtype = configInputs.vllmDtype;
                           patch.vllmEnablePrefixCaching = configInputs.vllmEnablePrefixCaching;
                         } else if (appType === 'tabbyapi') {
                           patch.tabbyModel = configInputs.tabbyModel;
                           patch.tabbyRevision = configInputs.tabbyRevision;
                           patch.tabbyGpuCount = parseInt(configInputs.tabbyGpuCount) || 0;
                           if (configInputs.tabbyHfToken) patch.tabbyHfToken = configInputs.tabbyHfToken;
                           patch.tabbyImageTag = configInputs.tabbyImageTag;
                           patch.tabbyCacheMode = configInputs.tabbyCacheMode;
                           if (configInputs.tabbyMaxSeqLen) patch.tabbyMaxSeqLen = parseInt(configInputs.tabbyMaxSeqLen);
                           if (configInputs.tabbyMaxBatchSize) patch.tabbyMaxBatchSize = parseInt(configInputs.tabbyMaxBatchSize);
                           patch.tabbyReasoning = configInputs.tabbyReasoning;
                           patch.tabbyToolFormat = configInputs.tabbyToolFormat;
                           patch.tabbyInlineModelLoading = configInputs.tabbyInlineModelLoading;
                           patch.tabbyDisableAuth = configInputs.tabbyDisableAuth;
                           patch.tabbyMemoryLimit = configInputs.tabbyMemoryLimit;
                           patch.tabbyShmSize = configInputs.tabbyShmSize;
                           patch.tabbyCpuLimit = configInputs.tabbyCpuLimit;
                           patch.tabbyExtraEnv = configInputs.tabbyExtraEnv;
                         } else if (appType === 'radiance') {
                           patch.radianceModel = configInputs.radianceModel;
                           patch.radianceFile = configInputs.radianceFile;
                           patch.radianceGpuCount = parseInt(configInputs.radianceGpuCount) || 0;
                           if (configInputs.radianceHfToken) patch.radianceHfToken = configInputs.radianceHfToken;
                           if (configInputs.radianceMaxModelLen) patch.radianceMaxModelLen = parseInt(configInputs.radianceMaxModelLen);
                           if (configInputs.radianceKvCacheDtype) patch.radianceKvCacheDtype = configInputs.radianceKvCacheDtype;
                           if (configInputs.radianceMaxNumSeqs) patch.radianceMaxNumSeqs = parseInt(configInputs.radianceMaxNumSeqs);
                         } else if (appType === 'openwebui') {
                           patch.openWebuiTargetId = configInputs.openWebuiTargetId;
                           patch.webuiEnableWebSearch = configInputs.webuiEnableWebSearch;
                           patch.webuiWebSearchEngine = configInputs.webuiWebSearchEngine;
                           if (configInputs.webuiWebSearchApiKey) patch.webuiWebSearchApiKey = configInputs.webuiWebSearchApiKey;
                         } else if (appType === 'hermes') {
                           patch.hermesTargetId = configInputs.hermesTargetId;
                         } else if (!pinnedBuildOf(appType)) {
                           patch.webRepo = configInputs.webRepo;
                           patch.webTag = configInputs.webTag;
                           if (hasDatabaseFor(appType)) {
                             patch.dbRepo = configInputs.dbRepo;
                             patch.dbTag = configInputs.dbTag;
                           }
                         }
                         updateAppConfig.mutate({ id: currentDeployment.id, patch });
                       }}
                       className="bg-purple-600 hover:bg-purple-500 text-white px-6 py-2 rounded-xl text-sm font-bold flex items-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
                     >
                       {updateAppConfig.isPending ? <Loader2 size={16} className="animate-spin" /> : <><RefreshCw size={16} /> Save &amp; Restart</>}
                     </button>
                 </div>
                 {updateAppConfig.isError && (
                   <p role="alert" className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-200 leading-relaxed">Nothing was changed: {errorMessage(updateAppConfig.error)}</p>
                 )}

                 {currentDeployment.appType === 'vllm' && (
                   <div className="border border-slate-700/60 bg-slate-900/40 rounded-2xl p-6 flex flex-col gap-4">
                     <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2"><Cpu size={16} className="text-blue-400" /> vLLM Settings</h5>
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Model ID</label>
                         <input value={configInputs.vllmModel} onChange={e => setConfigInputs(prev => ({ ...prev, vllmModel: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. meta-llama/Llama-3.2-3B-Instruct" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">GPU Count</label>
                         <select value={configInputs.vllmGpuCount} onChange={e => setConfigInputs(prev => ({ ...prev, vllmGpuCount: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all"><option value="1">1 GPU</option><option value="2">2 GPUs</option><option value="4">4 GPUs</option></select>
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">GPU Vendor</label>
                         <select value={configInputs.vllmGpuVendor} onChange={e => setConfigInputs(prev => ({ ...prev, vllmGpuVendor: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all"><option value="nvidia">NVIDIA CUDA</option><option value="amd">AMD ROCm</option></select>
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Token</label>
                         <input type="password" value={configInputs.vllmHfToken} onChange={e => setConfigInputs(prev => ({ ...prev, vllmHfToken: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Leave blank to keep current token" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Max Model Length</label>
                         <input type="number" value={configInputs.vllmMaxModelLen} onChange={e => setConfigInputs(prev => ({ ...prev, vllmMaxModelLen: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 32768" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">GPU Memory Utilization</label>
                         <input type="number" step="0.05" min="0" max="1" value={configInputs.vllmGpuMemUtil} onChange={e => setConfigInputs(prev => ({ ...prev, vllmGpuMemUtil: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 0.9" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Served Model Name</label>
                         <input value={configInputs.vllmServedModelName} onChange={e => setConfigInputs(prev => ({ ...prev, vllmServedModelName: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Alias exposed via the API — defaults to the model ID" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Max Concurrent Sequences</label>
                         <input type="number" value={configInputs.vllmMaxNumSeqs} onChange={e => setConfigInputs(prev => ({ ...prev, vllmMaxNumSeqs: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 256 (--max-num-seqs)" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Data Type</label>
                         <select value={configInputs.vllmDtype} onChange={e => setConfigInputs(prev => ({ ...prev, vllmDtype: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                           <option value="">Auto (model default)</option>
                           <option value="half">half / float16</option>
                           <option value="bfloat16">bfloat16</option>
                           <option value="float32">float32</option>
                         </select>
                       </div>
                       <div className="flex items-center gap-3 pt-6">
                         <input type="checkbox" id="cfg-prefix-caching" checked={configInputs.vllmEnablePrefixCaching} onChange={e => setConfigInputs(prev => ({ ...prev, vllmEnablePrefixCaching: e.target.checked }))} className="w-4 h-4 rounded border-slate-600 bg-slate-800 text-blue-600 focus:ring-blue-500" />
                         <label htmlFor="cfg-prefix-caching" className="text-sm text-slate-300 cursor-pointer select-none">Enable Prefix Caching</label>
                       </div>
                     </div>

                     <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-3">
                       <VllmToolCalling
                         idPrefix="cfg"
                         calling={vllmToolCalling}
                         enabled={configInputs.vllmToolCallingEnabled}
                         picked={configInputs.vllmToolCallParser}
                         scope={vllmParserScope}
                         onLookAgain={vllmToolCallingState.lookAgain}
                         refreshing={vllmToolCallingState.refreshing}
                         canLookAgain={vllmToolCallingState.canLookAgain}
                         onChange={({ enabled, picked }) => setConfigInputs(prev => ({ ...prev, vllmToolCallingEnabled: enabled, vllmToolCallParser: picked }))}
                       />
                     </div>

                     <div>
                       <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Additional Arguments</label>
                       <textarea value={configInputs.vllmExtraArgs} onChange={e => setConfigInputs(prev => ({ ...prev, vllmExtraArgs: e.target.value }))} rows={2} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Any other vllm serve flags, e.g. --swap-space 4" />
                     </div>
                   </div>
                 )}

                 {currentDeployment.appType === 'tabbyapi' && (
                   <div className="border border-slate-700/60 bg-slate-900/40 rounded-2xl p-6 flex flex-col gap-4">
                     <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2"><Cpu size={16} className="text-blue-400" /> TabbyAPI Settings</h5>
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Model ID</label>
                         <input value={configInputs.tabbyModel} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyModel: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. bartowski/Llama-3.2-3B-Instruct-exl2" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Revision / Branch</label>
                         <input value={configInputs.tabbyRevision} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyRevision: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 6.0bpw" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">GPU Count</label>
                         <select value={configInputs.tabbyGpuCount} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyGpuCount: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all"><option value="1">1 GPU</option><option value="2">2 GPUs</option><option value="4">4 GPUs</option></select>
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Token</label>
                         <input type="password" value={configInputs.tabbyHfToken} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyHfToken: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Leave blank to keep current token" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Cache Mode</label>
                         <select value={configInputs.tabbyCacheMode} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyCacheMode: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                           <option value="">FP16 (default)</option>
                           <option value="Q8">Q8</option>
                           <option value="Q6">Q6</option>
                           <option value="Q4">Q4</option>
                         </select>
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Max Sequence Length</label>
                         <input type="number" value={configInputs.tabbyMaxSeqLen} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyMaxSeqLen: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 32768" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Max Concurrent Generations</label>
                         <input type="number" value={configInputs.tabbyMaxBatchSize} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyMaxBatchSize: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 8" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Image Variant</label>
                         {tabbyTagsUnread ? (
                           <TypedTag why={tabbyTagsUnread} value={configInputs.tabbyImageTag} onChange={tabbyImageTag => setConfigInputs(prev => ({ ...prev, tabbyImageTag }))} />
                         ) : (
                           <select value={configInputs.tabbyImageTag} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyImageTag: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                             {!tabbyImageTagOptions.some((opt) => opt.tag === configInputs.tabbyImageTag) && <option value={configInputs.tabbyImageTag}>{loadingTabbyImageTags ? 'Checking available images...' : configInputs.tabbyImageTag}</option>}
                             {tabbyImageTagOptions.map(opt => (
                               <option key={opt.tag} value={opt.tag}>{opt.label}{opt.cached ? ' ✓ cached locally' : ''}</option>
                             ))}
                           </select>
                         )}
                         {loadingTabbyImageTags && <p className="text-[11px] text-slate-500 mt-1">Fetching available tags from ghcr.io...</p>}
                         {tabbyTagsStale && <ReadFailed unread={tabbyTagsStale} className="mt-1" />}
                         {tabbyCachedUnread && <ReadFailed unread={tabbyCachedUnread} className="mt-1" />}
                       </div>
                       <div className="flex items-center gap-3 pt-6">
                         <input type="checkbox" id="cfg-tabby-reasoning" checked={configInputs.tabbyReasoning} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyReasoning: e.target.checked }))} className="w-4 h-4 rounded border-slate-600 bg-slate-800 text-blue-600 focus:ring-blue-500" />
                         <label htmlFor="cfg-tabby-reasoning" className="text-sm text-slate-300 cursor-pointer select-none">Reasoning Model</label>
                       </div>
                       <div className="flex items-center gap-3 pt-6">
                         <input type="checkbox" id="cfg-tabby-inline" checked={configInputs.tabbyInlineModelLoading} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyInlineModelLoading: e.target.checked }))} className="w-4 h-4 rounded border-slate-600 bg-slate-800 text-blue-600 focus:ring-blue-500" />
                         <label htmlFor="cfg-tabby-inline" className="text-sm text-slate-300 cursor-pointer select-none">Allow Inline Model Loading</label>
                       </div>
                       <div className="flex items-center gap-3 pt-6">
                         <input type="checkbox" id="cfg-tabby-auth" checked={!configInputs.tabbyDisableAuth} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyDisableAuth: !e.target.checked }))} className="w-4 h-4 rounded border-slate-600 bg-slate-800 text-blue-600 focus:ring-blue-500" />
                         <label htmlFor="cfg-tabby-auth" className="text-sm text-slate-300 cursor-pointer select-none">Require API Key</label>
                       </div>
                     </div>

                     <div className="grid grid-cols-3 gap-3">
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Memory Limit (RAM)</label>
                         <input value={configInputs.tabbyMemoryLimit} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyMemoryLimit: e.target.value }))} title={resourcePlan?.basis ? `Computed from ${resourcePlan.basis}` : undefined} placeholder={resourcePlan?.memoryLimit ? `${resourcePlan.memoryLimit} — sized from the model` : 'e.g. 32G, 48G, 64G'} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                         {resourcePlanUnread && <ReadFailed unread={resourcePlanUnread} className="mt-1" />}
                         {resourcePlan?.refusal && (
                           <p className="text-[11px] text-amber-400 mt-1">{resourcePlan.refusal}</p>
                         )}
                         {resourcePlan?.unsized && (
                           <p className="text-[11px] text-amber-400 mt-1" role="alert">{resourcePlan.unsized}</p>
                         )}
                         {resourcePlan?.unbudgeted && (
                           <p className="text-[11px] text-amber-400 mt-1" role="alert">{resourcePlan.unbudgeted}</p>
                         )}
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Shared Memory (/dev/shm)</label>
                         <input value={configInputs.tabbyShmSize} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyShmSize: e.target.value }))} placeholder="e.g. 16Gi, 24Gi, 32Gi" className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">CPU Cores Limit</label>
                         <input value={configInputs.tabbyCpuLimit} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyCpuLimit: e.target.value }))} placeholder="e.g. 10, 16" className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                       </div>
                     </div>

                     <div>
                       <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Tool Call Format</label>
                       <select value={configInputs.tabbyToolFormat} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyToolFormat: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                         <option value="">None — tool calls won't be parsed</option>
                         {tabbyToolFormats.map(fmt => <option key={fmt} value={fmt}>{fmt}</option>)}
                       </select>
                     </div>

                     <div>
                       <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Additional Config (env overrides)</label>
                       <textarea value={configInputs.tabbyExtraEnv} onChange={e => setConfigInputs(prev => ({ ...prev, tabbyExtraEnv: e.target.value }))} rows={2} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="One per line, e.g. TABBY_MODEL_CHUNK_SIZE=4096" />
                     </div>
                   </div>
                 )}

                 {currentDeployment.appType === 'radiance' && (
                   <div className="border border-slate-700/60 bg-slate-900/40 rounded-2xl p-6 flex flex-col gap-4">
                     <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2"><Cpu size={16} className="text-blue-400" /> Radiance Settings</h5>
                     <p className="text-xs text-slate-400">
                       Runs {pinnedBuildOf('radiance') ?? 'the pinned Radiance release'}, the build Koala pins. Tool calls use the model&apos;s own chat template.
                     </p>
                     {typeof currentDeployment.radianceFile === 'string' && typeof currentDeployment.radiancePipeline === 'string' && (
                       <p className="text-xs text-slate-300 font-mono">{`Serves ${currentDeployment.radianceFile} of ${currentDeployment.radianceModel ?? ''}, which does ${currentDeployment.radiancePipeline}.`}</p>
                     )}
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label htmlFor="cfg-radiance-model" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Model ID</label>
                         <input id="cfg-radiance-model" value={configInputs.radianceModel} onChange={e => setConfigInputs(prev => ({ ...prev, radianceModel: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. StillDeadcode/minicpm5-2b-iq8r" />
                       </div>
                       <div>
                         <label htmlFor="cfg-radiance-file" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">.rad File</label>
                         <input id="cfg-radiance-file" value={configInputs.radianceFile} onChange={e => setConfigInputs(prev => ({ ...prev, radianceFile: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. minicpm5-2b-iq8r.rad" />
                       </div>
                       <div>
                         <label htmlFor="cfg-radiance-gpu-count" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">GPU Count</label>
                         <select id="cfg-radiance-gpu-count" value={configInputs.radianceGpuCount} onChange={e => setConfigInputs(prev => ({ ...prev, radianceGpuCount: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all"><option value="1">1 GPU</option><option value="2">2 GPUs</option><option value="4">4 GPUs</option></select>
                       </div>
                       <div>
                         <label htmlFor="cfg-radiance-hf-token" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">HuggingFace Token</label>
                         <input id="cfg-radiance-hf-token" type="password" value={configInputs.radianceHfToken} onChange={e => setConfigInputs(prev => ({ ...prev, radianceHfToken: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Leave blank to keep current token" />
                       </div>
                       <div>
                         <label htmlFor="cfg-radiance-max-model-len" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Max Model Length</label>
                         <input id="cfg-radiance-max-model-len" type="number" value={configInputs.radianceMaxModelLen} onChange={e => setConfigInputs(prev => ({ ...prev, radianceMaxModelLen: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="e.g. 131072" />
                       </div>
                       <div>
                         <label htmlFor="cfg-radiance-kv-cache-dtype" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">KV Cache Dtype</label>
                         <select id="cfg-radiance-kv-cache-dtype" value={configInputs.radianceKvCacheDtype} onChange={e => setConfigInputs(prev => ({ ...prev, radianceKvCacheDtype: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                           <option value="bf16">bf16 (default)</option>
                           <option value="i8">i8 — 8-bit integer KV cache with per-head scales</option>
                         </select>
                       </div>
                       <div>
                         <label htmlFor="cfg-radiance-max-num-seqs" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Max Concurrent Sequences</label>
                         <input id="cfg-radiance-max-num-seqs" type="number" value={configInputs.radianceMaxNumSeqs} onChange={e => setConfigInputs(prev => ({ ...prev, radianceMaxNumSeqs: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Leave blank for Radiance default" />
                       </div>
                     </div>
                   </div>
                 )}

                 {recognition && (
                   <div className="border border-slate-700/60 bg-slate-900/40 rounded-2xl p-6 flex flex-col gap-4">
                     <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2"><Cpu size={16} className="text-blue-400" /> Immich Settings</h5>
                     <div>
                       <label htmlFor="cfg-immich-gpu" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Photo recognition runs on</label>
                       <select id="cfg-immich-gpu" value={configInputs.immichGpu} onChange={e => setConfigInputs(prev => ({ ...prev, immichGpu: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                         {recognition.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                       </select>
                       {recognition.problem && <p className="text-[11px] text-amber-400/90 mt-2">{recognition.problem}</p>}
                     </div>
                   </div>
                 )}

                 {currentDeployment.appType === 'openwebui' && (
                   <div className="border border-slate-700/60 bg-slate-900/40 rounded-2xl p-6 flex flex-col gap-4">
                     <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2"><Cpu size={16} className="text-blue-400" /> Open WebUI Settings</h5>
                     <div>
                       <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">LLM Backend (vLLM / TabbyAPI Deployment)</label>
                       <select value={configInputs.openWebuiTargetId} onChange={e => setConfigInputs(prev => ({ ...prev, openWebuiTargetId: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                         <option value="">No backend (configure manually in Open WebUI)</option>
                         {deployments.filter((d) => (d.appType === 'vllm' || d.appType === 'tabbyapi' || d.appType === 'radiance') && d.status === 'running' && d.clusterId === currentDeployment.clusterId).map((d) => (
                           <option key={d.id} value={d.id}>{d.name} ({d.vllmModel || d.tabbyModel || d.radianceModel || (d.appType === 'tabbyapi' ? 'TabbyAPI' : d.appType === 'radiance' ? 'Radiance' : 'vLLM')})</option>
                         ))}
                       </select>
                       <p className="text-[11px] text-slate-500 mt-1">Only vLLM/TabbyAPI deployments on the same cluster are listed — Open WebUI reaches them over the cluster's internal network.</p>
                     </div>
                     <div className="flex items-center justify-between">
                       <div>
                         <div className="text-sm font-bold text-slate-200">Web Search</div>
                         <div className="text-xs text-slate-400 mt-0.5">Off by default the model has no internet access at all.</div>
                       </div>
                       <button
                         type="button"
                         onClick={() => setConfigInputs(prev => ({ ...prev, webuiEnableWebSearch: !prev.webuiEnableWebSearch }))}
                         className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 ${configInputs.webuiEnableWebSearch ? 'bg-blue-600' : 'bg-slate-700'}`}
                       >
                         <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${configInputs.webuiEnableWebSearch ? 'translate-x-6' : 'translate-x-1'}`} />
                       </button>
                     </div>
                     {configInputs.webuiEnableWebSearch && (
                       <div className="space-y-4 animate-in fade-in slide-in-from-top-2 duration-200">
                         <div>
                           <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Search Engine</label>
                           <select value={configInputs.webuiWebSearchEngine} onChange={e => setConfigInputs(prev => ({ ...prev, webuiWebSearchEngine: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
                             <option value="duckduckgo">DuckDuckGo — no API key needed</option>
                             <option value="tavily">Tavily</option>
                             <option value="brave">Brave Search</option>
                             <option value="serper">Serper</option>
                             <option value="bing">Bing</option>
                           </select>
                         </div>
                         {configInputs.webuiWebSearchEngine !== 'duckduckgo' && (
                           <div>
                             <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">API Key</label>
                             <input type="password" value={configInputs.webuiWebSearchApiKey} onChange={e => setConfigInputs(prev => ({ ...prev, webuiWebSearchApiKey: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 font-mono focus:border-blue-500 focus:outline-none transition-all" placeholder="Leave blank to keep current key" />
                           </div>
                         )}
                       </div>
                     )}
                   </div>
                 )}

                 {NO_WEB_UI_APP_TYPES.has(currentDeployment.appType || '') && (
                   <GameServerSettings
                     appType={currentDeployment.appType!}
                     value={gameSettings}
                     onChange={setGameSettings}
                   />
                 )}

                 {!NO_WEB_UI_APP_TYPES.has(currentDeployment.appType || '') && currentDeployment.appType !== 'vllm' && currentDeployment.appType !== 'tabbyapi' && currentDeployment.appType !== 'radiance' && currentDeployment.appType !== 'openwebui' && currentDeployment.appType !== 'hermes' && (
                   <div className="border border-slate-700/60 bg-slate-900/40 rounded-2xl p-6 flex flex-col gap-4">
                     <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2"><Layers size={16} className="text-indigo-400" /> Image Version</h5>
                     {pinnedBuildOf(currentDeployment.appType) ? (
                     <p className="text-sm text-slate-400">Runs {pinnedBuildOf(currentDeployment.appType)}, the build Koala pins.</p>
                     ) : (
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Docker Repository</label>
                         <input value={configInputs.webRepo} onChange={e => setConfigInputs(prev => ({ ...prev, webRepo: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                       </div>
                       <div>
                         <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Tag</label>
                         <input value={configInputs.webTag} onChange={e => setConfigInputs(prev => ({ ...prev, webTag: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                       </div>
                       {hasDatabaseFor(currentDeployment.appType) && (
                         <>
                           <div>
                             <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Database Repository</label>
                             <input value={configInputs.dbRepo} onChange={e => setConfigInputs(prev => ({ ...prev, dbRepo: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                           </div>
                           <div>
                             <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">Database Tag</label>
                             <input value={configInputs.dbTag} onChange={e => setConfigInputs(prev => ({ ...prev, dbTag: e.target.value }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all" />
                           </div>
                         </>
                       )}
                     </div>
                     )}
                   </div>
                 )}

                 <div>
                   <h5 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2 mb-4"><HardDrive size={16} className="text-purple-400" /> Storage Volumes</h5>
                 {currentDeployment.resizeRefused && (
                   <div role="status" aria-label="Resize refused" className="mb-4 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200 leading-relaxed">
                     {refusedResizeText(currentDeployment.resizeRefused)}
                   </div>
                 )}
                 {(currentDeployment.volumes ?? []).length === 0 ? (
                   <div className="flex-1 flex items-center justify-center border border-slate-700/50 rounded-2xl bg-slate-900/20 p-8">
                     <div className="text-center max-w-sm space-y-4">
                       <div className="inline-flex p-4 bg-slate-800 rounded-full border border-slate-700 text-slate-500">
                         <HardDrive size={32} />
                       </div>
                       <h5 className="text-base font-bold text-slate-300">No Volumes to Resize</h5>
                       <p className="text-xs text-slate-500 leading-relaxed">Koala does not resize this app's volumes.</p>
                     </div>
                   </div>
                 ) : (
                   <div className="grid grid-cols-2 gap-4 overflow-y-auto pr-2 custom-scrollbar">
                      {(currentDeployment.volumes ?? []).map(({ key: vol, size, growingTo }) => {
                        const currentVal = size ?? 'the size its chart picks';
                        const iconMap: Record<string, React.ReactNode> = {
                          db: <Database className="text-blue-400" size={24} />,
                          web: <Layers className="text-indigo-400" size={24} />,
                          library: <HardDrive className="text-purple-400" size={24} />,
                          metadata: <Box className="text-pink-400" size={24} />,
                          config: <Server className="text-orange-400" size={24} />,
                          server: <Activity className="text-amber-400" size={24} />
                        };
                        const nameMap: Record<string, string> = {
                          db: 'Database Volume',
                          web: 'Web Assets Volume',
                          library: 'Library Volume',
                          metadata: 'Metadata Volume',
                          config: 'Config Volume',
                          server: 'Server Storage'
                        };
                        return (
                          <div key={vol} className="p-6 rounded-2xl border border-slate-700 bg-slate-900/50 flex flex-col justify-between gap-4">
                           <div className="flex justify-between items-start">
                              <div className="flex gap-4">
                                 <div className="p-3 rounded-xl bg-slate-800 text-slate-400">{iconMap[vol] || <HardDrive size={24} />}</div>
                                 <div>
                                    <div className="font-bold text-base text-slate-200">{nameMap[vol] || vol}</div>
                                    <div className="text-[10px] text-slate-400 mt-0.5 uppercase font-mono tracking-wider">Key: {vol}</div>
                                 </div>
                              </div>
                              <div className="flex flex-col items-end gap-1">
                                <div className="text-[10px] font-black uppercase px-2 py-1 rounded bg-slate-800 text-slate-400 border border-slate-700">
                                   Current: {String(currentVal)}
                                </div>
                                {growingTo && (
                                  <div className="text-[10px] font-bold px-2 py-1 rounded bg-blue-500/10 text-blue-300 border border-blue-500/30">Growing to {growingTo}</div>
                                )}
                              </div>
                           </div>
                           <div className="text-xs text-slate-400 leading-relaxed min-h-[32px]">{getVolumeDescription(vol)}</div>
                           <div className="mt-2 flex items-center gap-4">
                             <label htmlFor={`vol-size-${vol}`} className="text-xs text-slate-500 font-bold whitespace-nowrap">Target Size:</label>
                             <div className="relative flex-1">
                               <input 
                                 id={`vol-size-${vol}`}
                                 type="text" 
                                 value={storageInputs[vol] || ''} 
                                 onChange={(e) => setStorageInputs(prev => ({ ...prev, [vol]: e.target.value }))}
                                 className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all"
                                 placeholder="e.g. 5Gi"
                               />
                             </div>
                           </div>
                          </div>
                        );
                      })}
                   </div>
                 )}
                 </div>
              </div>
            )}
           {logTab === 'general' && currentDeployment && (
             <div className="flex-1 flex flex-col gap-6 overflow-y-auto pr-2 custom-scrollbar">
                {(currentDeployment.deployNotes ?? []).length > 0 && (
                  <ul data-testid="deploy-notes" className="bg-amber-950/20 border border-amber-500/30 rounded-2xl p-4 flex flex-col gap-2 text-[12px] text-amber-200/90">
                    {(currentDeployment.deployNotes ?? []).map((line) => (
                      <li key={line} className="flex gap-2"><AlertTriangle size={14} className="shrink-0 text-amber-400" />{line}</li>
                    ))}
                  </ul>
                )}
                {currentDeployment.status === 'running' && currentDeployment.healthReason && (
                  <div role="status" aria-label="What of it does not run" className="bg-amber-950/20 border border-amber-500/30 rounded-2xl p-4 flex gap-2 text-[12px] text-amber-200/90 whitespace-pre-wrap">
                    <AlertTriangle size={14} className="shrink-0 text-amber-400" aria-hidden />{currentDeployment.healthReason}
                  </div>
                )}
                {currentDeployment.appType === 'immich' && (
                  <div className="bg-slate-900/50 border border-slate-700/60 rounded-2xl p-5 flex items-start gap-3 text-xs text-slate-300">
                    <Cpu size={16} className="text-sky-400 shrink-0 mt-0.5" aria-hidden />
                    <p data-testid="photo-recognition">{recognitionSaid(currentDeployment, itsCluster)}</p>
                  </div>
                )}
                {currentDeployment.status === 'deploying' && currentDeployment.startup && (
                  <ModelStartupPanel startup={currentDeployment.startup} />
                )}
                {currentDeployment.appType === 'radiance' && (
                  <div className="bg-slate-900/50 border border-slate-700/60 rounded-2xl p-5 flex items-start gap-3 text-xs text-slate-300">
                    <Shield size={16} className="text-amber-400 shrink-0 mt-0.5" aria-hidden />
                    <div className="space-y-1">
                      <div className="font-bold text-slate-200">{pinnedBuildOf('radiance') ? `Runs ${pinnedBuildOf('radiance')}, the build Koala pins.` : 'Runs the pinned Radiance build.'}</div>
                      <p className="text-slate-400">
                        Only Radiance&apos;s pods run with <span className="font-mono text-slate-200">seccomp=unconfined</span> and unlimited <span className="font-mono text-slate-200">memlock</span> (<span className="font-mono text-slate-200">IPC_LOCK</span>), which Radiance requires to start on AMD GPUs.
                      </p>
                    </div>
                  </div>
                )}
                {currentDeployment.status === 'unhealthy' && (
                  <div className="bg-amber-950/20 border-2 border-amber-500/30 rounded-2xl p-6 flex flex-col gap-4 animate-in fade-in duration-300">
                    <div className="flex items-center gap-3 text-amber-400">
                      <AlertTriangle size={24} />
                      <h4 className="font-bold text-lg">{currentDeployment.serverStopped ? 'Stopped: the model server will not start as it is set up' : 'Deployed, but not running'}</h4>
                    </div>
                    {currentDeployment.serverStopped ? (
                      <p className="text-slate-300 text-sm">
                        It crashed the same way at the same point of its start twice, so it would only
                        crash again. Koala stopped it so it no longer holds the GPU. Below is what
                        failed, in the server's own words. Change its settings and deploy it again.
                      </p>
                    ) : (
                      <p className="text-slate-300 text-sm">
                        The deploy finished and the Kubernetes objects were created correctly — the
                        container inside them isn't staying up. Below is why, as Koala read it from
                        its pod: the container's state, how it last ended, the pod's warnings and the
                        end of the log it wrote before it last ended. The pod is left in place; destroy
                        this deployment when you're done looking.
                      </p>
                    )}
                    {currentDeployment.healthReason && (
                      <div className="bg-slate-950 rounded-xl p-4 font-mono text-[11px] whitespace-pre-wrap border border-amber-500/20 text-amber-200/90 leading-relaxed shadow-inner">
                        {currentDeployment.healthReason}
                      </div>
                    )}
                    {currentDeployment.serverStopped && (
                      <div className="flex justify-end">
                        <button
                          onClick={() => setLogTab('storage')}
                          className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5"
                        >
                          <Settings size={14} /> Change its settings and deploy again
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {currentDeployment.status === 'failed' && (
                  <div className="bg-red-950/20 border-2 border-red-500/30 rounded-2xl p-6 flex flex-col gap-4 animate-in fade-in duration-300">
                    <div className="flex items-center gap-3 text-red-400">
                      <AlertTriangle size={24} />
                      <h4 className="font-bold text-lg">Deployment Failed</h4>
                    </div>
                    {currentDeployment.failure && (
                      <div data-testid="deploy-failure" className="bg-slate-950 rounded-xl p-4 font-mono text-[11px] overflow-y-auto whitespace-pre-wrap border border-red-500/20 text-red-200/90 leading-relaxed max-h-96 shadow-inner">{currentDeployment.failure}</div>
                    )}
                    <p className="text-slate-300 text-sm">
                      Below is the end of the deployment logs:
                    </p>
                    <div className="bg-slate-950 rounded-xl p-4 font-mono text-[11px] overflow-y-auto whitespace-pre-wrap border border-red-500/20 text-red-200/90 leading-relaxed max-h-60 shadow-inner">
                      {initialLogs?.content ? initialLogs.content.trim().split('\n').slice(-15).join('\n') : 'No provisioning logs found.'}
                    </div>
                    <div className="flex justify-end">
                      <button
                        onClick={() => setLogTab('provision')}
                        className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-lg shadow-red-950/50"
                      >
                        <Terminal size={14} /> View Full Logs
                      </button>
                    </div>
                  </div>
                )}
               <div className="grid grid-cols-4 gap-6">
                 <div className="bg-slate-900/50 border border-slate-700/60 p-6 rounded-2xl">
                   <div className="text-[10px] font-black uppercase text-slate-500 tracking-wider mb-1">Status</div>
                   <div className="flex items-center gap-2">
                     <div className={`w-2.5 h-2.5 rounded-full ${currentDeployment.status === 'running' ? 'bg-green-500' : currentDeployment.status === 'deploying' ? 'bg-yellow-500 animate-pulse' : currentDeployment.status === 'unhealthy' ? 'bg-amber-500' : 'bg-red-500'}`}></div>
                     <span className="font-bold text-lg uppercase text-slate-200">{currentDeployment.status}</span>
                   </div>
                 </div>
                 <div className="bg-slate-900/50 border border-slate-700/60 p-6 rounded-2xl">
                   <div className="text-[10px] font-black uppercase text-slate-500 tracking-wider mb-1">Application Type</div>
                   <span className="font-bold text-lg text-slate-200 uppercase">{currentDeployment.appType || 'odoo'}</span>
                 </div>
                 <div className="bg-slate-900/50 border border-slate-700/60 p-6 rounded-2xl">
                   <div className="text-[10px] font-black uppercase text-slate-500 tracking-wider mb-1">Orchestration</div>
                   <span className="font-bold text-lg text-slate-200 uppercase">{currentDeployment.strategy || 'helm'}</span>
                 </div>
                 <div className="bg-slate-900/50 border border-slate-700/60 p-6 rounded-2xl">
                    <div className="text-[10px] font-black uppercase text-slate-500 tracking-wider mb-1">VPN Routing</div>
                    <span className="font-bold text-lg text-slate-200 uppercase flex items-center gap-1.5">
                      {currentDeployment.vpnEnabled ? (
                        <span className="text-green-400 flex items-center gap-1">
                          <Shield size={16} /> Active ({currentDeployment.vpnProtocol})
                        </span>
                      ) : (
                        <span className="text-slate-500">Disabled</span>
                      )}
                    </span>
                  </div>
               </div>

               {NO_WEB_UI_APP_TYPES.has(currentDeployment.appType || '') ? (
                 <div className="bg-gradient-to-r from-blue-950/30 to-indigo-950/30 border border-blue-500/20 rounded-2xl p-8 flex flex-col gap-4">
                   <h4 className="text-xl font-bold flex items-center gap-2"><Zap className="text-blue-400" size={20} /> How players connect</h4>
                   <p className="text-slate-400 text-sm leading-relaxed max-w-2xl">
                     This is a UDP game server, so it doesn't go through the instance's edge that
                     web apps use — players connect straight to the cluster node on the game port.
                   </p>
                   <div className="flex items-center gap-3">
                     <code className="px-4 py-2 rounded-xl bg-slate-950 border border-slate-800 text-blue-300 font-mono text-sm">
                       {(clusters.find((c) => c.id === currentDeployment.clusterId)?.meshIp) || '<node-ip>'}:8211
                     </code>
                     <span className="text-[11px] text-slate-500">
                       Enter this under “Join via IP” in Palworld.
                     </span>
                   </div>
                   <p className="text-[11px] text-slate-600 leading-relaxed">
                     This is the machine's address on the mesh. Players outside it reach the server only
                     where the machine's own network lets 8211/udp in.
                   </p>
                 </div>
               ) : (
               <div className="bg-gradient-to-r from-blue-950/30 to-indigo-950/30 border border-blue-500/20 rounded-2xl p-8 flex flex-col gap-6">
                 <div>
                   <h4 className="text-xl font-bold mb-2 flex items-center gap-2"><Zap className="text-blue-400" size={20} /> Network Exposure</h4>
                   <p className="text-slate-400 text-sm leading-relaxed max-w-2xl">
                     Expose this app on this computer at its own .localhost address, or publicly at its own address where this instance has a domain — both behind Koala sign-in unless you make it public. Either or both.
                   </p>
                 </div>

                 <div className="flex flex-col gap-4 pt-4 border-t border-slate-800/80">
                   <div className="flex items-center gap-4 flex-wrap">
                     {currentDeployment.status === 'running' ? (
                       <>
                         {currentDeployment.isExposedPublicly ? (
                           <button
                             disabled={(exposeApp.isPending && exposeApp.variables?.mode === 'public') || (unexposeApp.isPending && unexposeApp.variables?.mode === 'public')}
                             onClick={() => unexposeApp.mutate({ id: currentDeployment.id, mode: 'public' })}
                             className="px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition-all bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
                           >
                             {unexposeApp.isPending && unexposeApp.variables?.mode === 'public' ? <Loader2 size={18} className="animate-spin" /> : <X size={18} />}
                             Unexpose Publicly
                           </button>
                         ) : (
                           <button
                             disabled={exposeApp.isPending && exposeApp.variables?.mode === 'public'}
                             onClick={() => exposeApp.mutate({ id: currentDeployment.id, mode: 'public' })}
                             className="px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition-all bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-900/20 disabled:opacity-50"
                           >
                             {exposeApp.isPending && exposeApp.variables?.mode === 'public' ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
                             Expose Publicly
                           </button>
                         )}
                         {currentDeployment.isExposedLocally ? (
                           <button
                             disabled={(exposeApp.isPending && exposeApp.variables?.mode === 'local') || (unexposeApp.isPending && unexposeApp.variables?.mode === 'local')}
                             onClick={() => unexposeApp.mutate({ id: currentDeployment.id, mode: 'local' })}
                             className="px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition-all bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
                           >
                             {unexposeApp.isPending && unexposeApp.variables?.mode === 'local' ? <Loader2 size={18} className="animate-spin" /> : <X size={18} />}
                             Unexpose Locally
                           </button>
                         ) : (
                           <button
                             disabled={exposeApp.isPending && exposeApp.variables?.mode === 'local'}
                             onClick={() => exposeApp.mutate({ id: currentDeployment.id, mode: 'local' })}
                             className="px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition-all bg-slate-700 hover:bg-slate-600 text-white disabled:opacity-50"
                           >
                             {exposeApp.isPending && exposeApp.variables?.mode === 'local' ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
                             Expose Locally
                           </button>
                         )}
                       </>
                     ) : (
                       <div className="text-sm font-semibold text-yellow-500 bg-yellow-500/10 px-4 py-2.5 rounded-lg border border-yellow-500/20 flex items-center gap-2">
                         <AlertTriangle size={16} /> Exposure controls are only available when the deployment is running.
                       </div>
                     )}
                   </div>

                   {(currentDeployment.isExposedPublicly || currentDeployment.isExposedLocally) && (
                      <div className="mt-4 p-6 bg-slate-900/60 border border-slate-700/80 rounded-2xl flex flex-col gap-4 animate-in fade-in slide-in-from-top-2 duration-300">
                        {currentDeployment.isExposedPublicly && currentDeployment.publicExposureUrl && (
                          <div className="flex items-center justify-between">
                            <div>
                              <div className="text-[10px] font-black uppercase text-green-500 tracking-wider mb-1 flex items-center gap-1.5">
                                <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                                Public Access URL
                              </div>
                              <a href={safeHref(currentDeployment.publicExposureUrl + (currentDeployment.exposurePath || ''))} target="_blank" rel="noreferrer" className="group flex items-center gap-1.5 text-lg font-bold text-blue-400 hover:text-blue-300 transition-colors">
                                <span>{currentDeployment.publicExposureUrl}{currentDeployment.exposurePath || ''}</span>
                                <ExternalLink size={16} className="opacity-70 group-hover:opacity-100 transition-opacity" />
                              </a>
                            </div>
                            <span className="text-[10px] font-bold px-3 py-1 rounded-full bg-green-500/10 text-green-400 border border-green-500/20 uppercase tracking-wider">
                              {currentDeployment.publicAccess === 'public' ? 'Public' : 'Private'}
                            </span>
                          </div>
                        )}
                        {currentDeployment.isExposedLocally && currentDeployment.localExposureUrl && (
                          <div className={`flex items-center justify-between ${currentDeployment.isExposedPublicly ? 'pt-4 border-t border-slate-800/80' : ''}`}>
                            <div>
                              <div className="text-[10px] font-black uppercase text-amber-500 tracking-wider mb-1 flex items-center gap-1.5">
                                <div className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                Local Access URL
                              </div>
                              <a href={safeHref(currentDeployment.localExposureUrl + (currentDeployment.exposurePath || ''))} target="_blank" rel="noreferrer" className="group flex items-center gap-1.5 text-lg font-bold text-blue-400 hover:text-blue-300 transition-colors">
                                <span>{currentDeployment.localExposureUrl}{currentDeployment.exposurePath || ''}</span>
                                <ExternalLink size={16} className="opacity-70 group-hover:opacity-100 transition-opacity" />
                              </a>
                            </div>
                            <span className="text-[10px] font-bold px-3 py-1 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20 uppercase tracking-wider">Active</span>
                          </div>
                        )}

                        <div className="pt-4 border-t border-slate-800/80 flex flex-col gap-2">
                          <label htmlFor="exposure-path-input" className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Target Route Path</label>
                          <div className="flex items-center gap-3">
                            <div className="flex-1 flex items-center bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-300 focus-within:border-blue-500/50 transition-all font-mono">
                              <span className="text-slate-600 select-none">{currentDeployment.exposureUrl}</span>
                              <input
                                id="exposure-path-input"
                                type="text"
                                placeholder="/path/to/app"
                                value={exposurePathInput}
                                onChange={(e) => setExposurePathInput(e.target.value)}
                                onBlur={() => updateExposurePath.mutate({ id: currentDeployment.id, path: exposurePathInput })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    updateExposurePath.mutate({ id: currentDeployment.id, path: exposurePathInput });
                                    e.currentTarget.blur();
                                  }
                                }}
                                className="flex-1 bg-transparent border-0 focus:ring-0 focus:outline-none p-0 ml-0.5 text-slate-200 font-mono text-xs leading-relaxed"
                              />
                            </div>
                            <button
                              type="button"
                              disabled={updateExposurePath.isPending}
                              onClick={() => updateExposurePath.mutate({ id: currentDeployment.id, path: exposurePathInput })}
                              className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 hover:border-slate-600 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                            >
                              {updateExposurePath.isPending ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                              Save Route
                            </button>
                          </div>
                          <span className="text-[10px] text-slate-500 leading-normal">
                            Edit the sub-path appended to the exposure URL (e.g. <code>/web/database/selector</code>). Saves automatically on blur or pressing Enter.
                          </span>
                        </div>
                        <AppAccessPanel deployment={currentDeployment} />
                        {can('manage-people') && <AppPeople app={currentDeployment.id} name={currentDeployment.name} />}
                      </div>
                    )}
                 </div>
               </div>
               )}
             </div>
           )}
{logTab !== 'modules' && logTab !== 'general' && logTab !== 'storage' && logTab !== 'health' && (
              <div className={`flex-1 bg-slate-950 rounded-xl p-6 font-mono text-[11px] overflow-y-auto border border-slate-700/50 shadow-inner custom-scrollbar text-blue-100/90 leading-relaxed relative ${logTab === 'diagnostics' ? 'overflow-x-auto whitespace-pre' : 'whitespace-pre-wrap'}`}>
                 {logTab === 'app' && selectedPod && (
                   <div className="sticky top-0 float-right ml-4 mb-2 text-[9px] text-slate-600 bg-slate-950/90 px-2 py-1 rounded-lg border border-slate-800" title="Last time a new log line arrived over the socket">
                     {lastLogAt ? `last log ${new Date(lastLogAt).toLocaleTimeString()}` : 'waiting for logs...'}
                   </div>
                 )}
                 {logUnread && <ReadFailed unread={logUnread} />}
                 {nothingRead(logUnread) ? null :
                 logTab === 'provision' ? <AnsiText text={((initialLogs?.content || '') + socketLogs) || 'Loading flow...'} /> :
                 logTab === 'helm' ? <AnsiText text={helmStatus?.content || 'Fetching Helm...'} /> :
                 logTab === 'diagnostics' ? <AnsiText text={diagnostics?.content || 'Scanning cluster for errors...'} /> :
                 (selectedPod ? <AnsiText text={kubeLogs || `Connected...`} /> : 'Select a pod to begin tailing.')}
                <div ref={logEndRef} />
              </div>
            )}
        </div>
      </div>
    </div>
  );
}
