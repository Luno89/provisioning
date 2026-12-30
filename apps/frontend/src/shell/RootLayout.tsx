import { useState, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { MACHINE_CLUSTER_CHANGED } from '@koala/engine-core/machine-join';
import { Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BellRing, Loader2, X } from 'lucide-react';
import { releaseNotice, toastOf, type ToastKind } from '../features/platform';
import Sidebar from './Sidebar';
import Brand from './Brand';
import More from './More';
import PhoneBar from './PhoneBar';
import { usePhoneWidth } from '../shared/lib/use-phone-width';
import { Standalone } from '../shared/components/Standalone';
import { ShellContextInstance, type ShellContext } from '../features/infrastructure';
import { PendingApprovals } from '../features/engine';
import { AccountPage, JoinProject, Launcher, Login, pendingJoin } from '../features/accounts';
import { ClusterLogs } from '../features/infrastructure';
import { errorMessage } from '../api/client';
import { releaseKeys, type OdooRelease } from '../features/releases';
import { parseHash, useCan, useShellStore, startHistorySync } from '../features/platform';
import { askedWhoIsSignedIn, askWhoIsSignedIn, heardChange, onRefused, reconnectSocket, useAskedAgainOnState, unsavedNow, useSessionChanged, useSigningOut, useSocketEvent } from '../features/platform';
import { againAsked, getMe, logout, projectsOnPlace, resumePathFrom, signInKeys, signInPlace } from '../features/platform';
import { INSTANCE_GO_URL, useMyInstance } from '../features/instances';
import { NoInstance } from '../features/instances';
import { RootAdmin } from '../features/instances';
import { RemoveAccountPage } from '../features/accounts';
import { defaultModelKeys, providerKeys } from '../features/models';
import { useHomeChanges } from '../features/home';
import { infrastructureKeys, runningKeys } from '../features/infrastructure';
import { listClusters, clusterKeys } from '../features/infrastructure';
import { listDeployments, deploymentKeys, deployApp as deployAppApi, destroyResource as destroyResourceApi } from '../features/apps';
import { listProviders, credentialKeys } from '../features/infrastructure';
import { useGroveChanges, useTalkChanges } from '../features/projects';
import { safeHref } from '../shared/lib/safe-href';
import { unreadOf } from '../shared/lib/unread';
import ReadFailed from '../shared/components/ReadFailed';
import { LeaveQuestion } from '../shared/components/LeaveQuestion';

const TOAST_TONE: Record<ToastKind, { border: string; icon: string }> = {
  destroyed: { border: 'border-green-500', icon: 'text-green-500' },
  external: { border: 'border-yellow-500', icon: 'text-yellow-500' },
  info: { border: 'border-sky-500', icon: 'text-sky-400' },
  error: { border: 'border-rose-500', icon: 'text-rose-400' },
};

const PAGES_OF_ROOT = ['/account', '/remove-account', '/projects-on'];

function Toasts() {
  const notifications = useShellStore((s) => s.notifications);
  const dismissNotification = useShellStore((s) => s.dismissNotification);
  return (
    <div className="fixed top-6 right-6 z-[60] space-y-3 max-[760px]:left-3 max-[760px]:right-3 max-[760px]:top-3">
      {notifications.map((n) => {
        const toast = toastOf(n);
        const tone = TOAST_TONE[toast.kind];
        return (
          <div key={n.nid} className={`bg-slate-800 border-l-4 ${tone.border} p-4 rounded-lg shadow-2xl flex items-center gap-4 min-w-[300px] max-w-[420px] animate-in slide-in-from-right`}>
            <BellRing className={`${tone.icon} shrink-0`} size={20} />
            <div className="flex-1 min-w-0">
              <div className="text-[10px] font-black uppercase text-slate-500 tracking-tighter">{toast.label}</div>
              <div className="text-sm font-bold break-words">{toast.text}</div>
            </div>
            <button onClick={() => dismissNotification(n.nid)} aria-label="Dismiss" className="text-slate-500 hover:text-slate-200 shrink-0 self-start">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function RootLayout() {
  const navigate = useNavigate();
  const setUser = useShellStore((s) => s.setUser);
  const pushNotification = useShellStore((s) => s.pushNotification);
  const signOut = useSigningOut();
  const [leaving, setLeaving] = useState(false);
  const [unsaved, setUnsaved] = useState<string | undefined>(undefined);

  const leave = async () => {
    setUnsaved(undefined);
    setLeaving(true);
    try {
      const endAtRoot = safeHref(await signOut(async () => {
        const at = await logout();
        flushSync(() => setUser(null));
        return at;
      }));
      if (endAtRoot) return window.location.assign(endAtRoot);
      setLeaving(false);
      void navigate({ to: '/' });
    } catch (err) {
      setLeaving(false);
      pushNotification({ type: 'error', message: `Could not sign you out: ${errorMessage(err)}` });
    }
  };

  const askToLeave = () => {
    const edits = unsavedNow();
    if (edits.length > 0) setUnsaved(edits.join(', '));
    else void leave();
  };

  return (
    <>
      <div className="contents" inert={leaving}><Shell leaving={leaving} handleLogout={askToLeave} /></div>
      <Toasts />
      {unsaved !== undefined && <LeaveQuestion what={unsaved} onStay={() => setUnsaved(undefined)} onLeave={() => void leave()} />}
      {leaving && (
        <div role="status" className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0d0f14] text-slate-100 font-sans">
          <p className="text-sm text-slate-300">Signing you out of Koala…</p>
        </div>
      )}
    </>
  );
}

function Shell({ leaving, handleLogout }: { leaving: boolean; handleLogout: () => void }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();

  const user = useShellStore((s) => s.user);
  const can = useCan();
  const setUser = useShellStore((s) => s.setUser);
  const authLoading = useShellStore((s) => s.authLoading);
  const setAuthLoading = useShellStore((s) => s.setAuthLoading);

  useEffect(() => startHistorySync(), []);

  const phone = usePhoneWidth();
  const showsMore = useShellStore((s) => s.moreOpen) && phone;

  const [clusterLogs, setClusterLogs] = useState<string | null>(null);
  const confirmDestroy = useShellStore((s) => s.confirmDestroy);
  const setConfirmDestroy = useShellStore((s) => s.setConfirmDestroy);
  const pushNotification = useShellStore((s) => s.pushNotification);
  const dismissNotification = useShellStore((s) => s.dismissNotification);
  const clearDestroyFor = useShellStore((s) => s.clearDestroyFor);
  
  const [removeModelFor, setRemoveModelFor] = useState<string | null>(null);
  const removeModel = Boolean(confirmDestroy && removeModelFor === confirmDestroy.id);

  useEffect(() => {
    if (user) reconnectSocket();
  }, [user]);

  useAskedAgainOnState();

  useEffect(() => onRefused(() => { void askedWhoIsSignedIn(getMe, () => setUser(null)); }), [setUser]);

  const [whoAsked, setWhoAsked] = useState(0);
  const [whoFailed, setWhoFailed] = useState<string | undefined>(undefined);

  useSessionChanged({
    signedIn: (data) => { setWhoFailed(undefined); setUser(data); },
    failed: (err) => { setWhoFailed(errorMessage(err)); },
  });

  useEffect(() => askWhoIsSignedIn(getMe, {
    answered: (data) => {
      setWhoFailed(undefined);
      if (data) setUser(data);
      setAuthLoading(false);
    },
    failed: (err) => { setWhoFailed(errorMessage(err)); },
  }), [setUser, setAuthLoading, whoAsked]);

  const again = againAsked(window.location.search);
  const signInUrl = useQuery({ queryKey: signInKeys.place(), queryFn: signInPlace, enabled: !authLoading && (!user || again) && !leaving, staleTime: Infinity, select: (place) => place.url });
  const placement = useMyInstance(Boolean(user));
  useEffect(() => {
    const resume = user && !againAsked(window.location.search) ? resumePathFrom(window.location.search) : undefined;
    if (resume) window.location.assign(resume);
  }, [user]);
  const resume = resumePathFrom(window.location.search);
  const joinCode = location.pathname === '/join' ? (location.search as { code?: unknown }).code : undefined;
  const joining = joinCode === undefined ? undefined : String(joinCode);
  const projectsOnPage = location.pathname === '/projects-on';
  const comingBack = PAGES_OF_ROOT.includes(location.pathname) ? `/#${location.href}` : undefined;
  const turnedAway = projectsOnPage && (location.search as { refused?: unknown }).refused !== undefined;
  useEffect(() => {
    const signIn = safeHref(signInUrl.data);
    if (!user && !resume && signIn && !leaving && !joining) window.location.assign(comingBack ? `${signIn}?${new URLSearchParams({ next: comingBack }).toString()}` : signIn);
  }, [user, resume, signInUrl.data, leaving, joining, comingBack]);
  const adminPage = (location.pathname === '/admin' && can('manage-accounts')) || ((location.pathname === '/dependencies' || location.pathname === '/mail' || location.pathname === '/monitoring') && can('administer'));
  const removalPage = location.pathname === '/remove-account';
  const accountPage = location.pathname === '/account';
  const atRoot = Boolean(placement.data && !placement.data.servesTenants);
  useEffect(() => {
    const kept = atRoot && !joining ? pendingJoin() : undefined;
    if (kept) void navigate({ to: '/join', search: { code: kept.code } as never });
  }, [atRoot, joining, navigate]);
  useEffect(() => {
    if (placement.data && !placement.data.servesTenants && placement.data.instance && !placement.data.instance.unreachableSince && !placement.data.instance.signInWaiting && !adminPage && !accountPage && !removalPage && !projectsOnPage && !joining && !pendingJoin()) window.location.assign(INSTANCE_GO_URL);
  }, [placement.data, adminPage, accountPage, removalPage, projectsOnPage, joining]);

  const onKoala = Boolean(user) && placement.isSuccess && placement.data.servesTenants;
  const tenant = onKoala && can('use');
  const onlyApps = onKoala && !can('use') && user?.projects?.length === 0;
  const sharedPlace = useQuery({ queryKey: ['auth', 'projects-on'], queryFn: projectsOnPlace, staleTime: Infinity, enabled: onlyApps });
  const sentOn = onlyApps && sharedPlace.data !== null;
  useEffect(() => {
    const place = sentOn ? safeHref(sharedPlace.data) : undefined;
    if (place) window.location.assign(place);
  }, [sentOn, sharedPlace.data]);
  const projectsOnly = onKoala && !can('use') && !sentOn;
  const inProjects = location.pathname === '/projects' || location.pathname.startsWith('/projects/');
  useEffect(() => {
    if (!projectsOnly || inProjects || location.pathname === '/') return;
    pushNotification({ type: 'info', message: `${location.pathname} is only for this Koala's owner; here are the projects you are on.` });
    void navigate({ to: '/projects', replace: true });
  }, [projectsOnly, inProjects, navigate, location.pathname, pushNotification]);
  const clustersRead = useQuery({ queryKey: clusterKeys.list(), queryFn: listClusters, refetchInterval: 3000, enabled: tenant });
  const deploymentsRead = useQuery({ queryKey: deploymentKeys.list(), queryFn: listDeployments, enabled: tenant });
  const providersRead = useQuery({ queryKey: credentialKeys.list(), queryFn: listProviders, enabled: tenant });
  const clusters = clustersRead.data ?? [];
  const deployments = deploymentsRead.data ?? [];
  const providers = providersRead.data ?? [];
  const shellUnread = unreadOf({ clusters: clustersRead, apps: deploymentsRead, 'cloud providers': providersRead });

  const destroyingDeployment = confirmDestroy ? deployments.find((d) => d.id === confirmDestroy.id) : undefined;
  const destroyingModel = destroyingDeployment?.appType === 'vllm'
    ? destroyingDeployment.vllmModel
    : destroyingDeployment?.appType === 'tabbyapi'
      ? destroyingDeployment.tabbyModel
      : destroyingDeployment?.appType === 'radiance'
        ? destroyingDeployment.radianceModel
        : undefined;

  useSocketEvent<{ runId: string; regressions: string[] }>('bench-regression', (data) => {
    pushNotification({
      type: 'error',
      message: `The bench found ${data.regressions.length} regression${data.regressions.length === 1 ? '' : 's'}: ${data.regressions.join(', ')} passed before and fail now. See Agents, under Checks of the agent each one is for.`,
    });
  });

  useSocketEvent<{ change: 'fired' | 'resolved'; episode: { summary: string } }>('monitoring-alert', (data) => {
    pushNotification({
      type: data.change === 'fired' ? 'error' : 'success',
      message: data.change === 'fired' ? `Alert: ${data.episode.summary}. See Home, under Needs you.` : `Resolved: ${data.episode.summary}.`,
    });
  });

  useSocketEvent<{ agent: string; better: string[]; worse: string[] }>('agent-change-ready', (data) => {
    pushNotification({
      type: 'info',
      message: `A proposed prompt change for ${data.agent} has been compared on the bench (${data.better.length} better, ${data.worse.length} worse). Review it on Agents → ${data.agent} → Proposed changes.`,
    });
  });

  useSocketEvent<{ id: string; name?: string; modelRemoved?: boolean; modelKept?: string; modelError?: string }>('resource-destroyed', (data) => {
    const nid = pushNotification(data);
    if (data.modelError) {
      pushNotification({ type: 'error', message: `${data.name ?? 'App'} was destroyed, but its downloaded model could not be removed: ${data.modelError}` });
    } else if (data.modelKept) {
      pushNotification({ type: 'info', message: `${data.name ?? 'App'} was destroyed; downloaded model kept (${data.modelKept}).` });
    } else if (data.modelRemoved) {
      pushNotification({ type: 'info', message: `${data.name ?? 'App'} was destroyed and its downloaded model was removed from the machine.` });
    }

    const at = parseHash(window.location.hash);
    if (at?.view === 'apps' && at.path[0] === data.id) void navigate({ to: '/apps' });
    clearDestroyFor(data.id);

    void heardChange(queryClient, { queryKey: ['clusters'] });
    void heardChange(queryClient, { queryKey: ['deployments'] });
    void heardChange(queryClient, { queryKey: ['local-agent-models'] });
    setTimeout(() => dismissNotification(nid), 5000);
  });

  const [releasesNoticed] = useState(() => new Set<string>());
  useSocketEvent<OdooRelease>('odoo-release-updated', (release) => {
    void heardChange(queryClient, { queryKey: releaseKeys.list(release.projectId) });
    const notice = releaseNotice(releasesNoticed, release);
    if (notice) pushNotification(notice);
  });

  useGroveChanges();
  useTalkChanges();
  useHomeChanges({ enabled: tenant && can('use') });

  useSocketEvent('deployment-updated', () => {
    void heardChange(queryClient, { queryKey: ['deployments'] });
    void heardChange(queryClient, { queryKey: infrastructureKeys.overview() });
    void heardChange(queryClient, { queryKey: runningKeys.view() });
    void heardChange(queryClient, { queryKey: providerKeys.list() });
    void heardChange(queryClient, { queryKey: defaultModelKeys.current() });
  });

  useSocketEvent(MACHINE_CLUSTER_CHANGED, () => {
    void heardChange(queryClient, { queryKey: ['deployments'] });
    void heardChange(queryClient, { queryKey: ['clusters'] });
    void heardChange(queryClient, { queryKey: ['infrastructure'] });
  });

  const reportFailure = (what: string) => (err: unknown) =>
    pushNotification({ type: 'error', message: `${what}: ${errorMessage(err)}` });

  const deployApp = useMutation({ 
    mutationFn: (newApp: unknown) => deployAppApi<{ id: string; message: string; state: 'running' | 'waiting' }>(newApp),
    onSuccess: (res) => { 
      void queryClient.invalidateQueries({ queryKey: ['deployments'] }); 
      if (res.state === 'waiting') pushNotification({ type: 'info', message: res.message });
      void navigate({ to: '/apps/$id/$tab', params: { id: res.id, tab: 'logs' } });
    },
    onError: reportFailure('Could not deploy the app'),
  });

  const destroyResource = useMutation({
    mutationFn: ({ id, removeModel: dropModel }: { id: string; removeModel?: boolean }) =>
      (dropModel ? destroyResourceApi(id, { removeModel: true }) : destroyResourceApi(id)),
    onSuccess: (_, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['clusters'] });
      void queryClient.invalidateQueries({ queryKey: ['deployments'] });
      setRemoveModelFor(null);
      setConfirmDestroy(null);
      void navigate({ to: '/apps/$id/$tab', params: { id: variables.id, tab: 'logs' } });
    },
    onError: reportFailure('Could not destroy that'),
  });

  const signInAtRoot = () => {
    const signIn = safeHref(signInUrl.data);
    if (signIn) window.location.assign(signIn);
  };

  if (whoFailed !== undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0d0f14] text-slate-100 font-sans p-6">
        <div className="max-w-md space-y-4 text-center">
          <AlertTriangle className="mx-auto w-8 h-8 text-amber-400" />
          <p role="alert" className="text-sm">Koala could not tell who is signed in: {whoFailed}</p>
          <div className="flex justify-center">
            <button type="button" onClick={() => { setWhoFailed(undefined); setWhoAsked((asked) => asked + 1); }} className="rounded border border-slate-600 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800">Try again</button>
          </div>
        </div>
      </div>
    );
  }

  if (!authLoading && !user && joining && signInUrl.data) {
    return <JoinProject code={joining} user={null} onSignIn={signInAtRoot} />;
  }

  if (authLoading || ((!user || again) && signInUrl.isPending) || (!user && !resume && signInUrl.data) || (user && placement.isPending)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0d0f14] text-slate-100 font-sans">
        <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
      </div>
    );
  }

  if ((!user || again) && resume && signInUrl.data) {
    return <Login resume={resume} start={signInUrl.data} invite={pendingJoin()} />;
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0d0f14] text-slate-100 font-sans p-6">
        <div className="max-w-md space-y-4 text-center">
          <AlertTriangle className="mx-auto w-8 h-8 text-amber-400" />
          <p className="text-sm">Koala could not find where to sign in: {signInUrl.isError ? errorMessage(signInUrl.error) : 'the server named no place'}</p>
          <div className="flex justify-center">
            <button type="button" onClick={() => void signInUrl.refetch()} className="rounded border border-slate-600 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800">Try again</button>
          </div>
        </div>
      </div>
    );
  }

  if (placement.isError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0d0f14] text-slate-100 font-sans p-6">
        <div className="max-w-md space-y-4 text-center">
          <AlertTriangle className="mx-auto w-8 h-8 text-amber-400" />
          <p className="text-sm">Koala could not tell whether this server holds your work: {errorMessage(placement.error)}</p>
          <div className="flex justify-center gap-3">
            <button type="button" onClick={() => void placement.refetch()} className="rounded border border-slate-600 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800">Try again</button>
            <button type="button" onClick={() => void handleLogout()} className="rounded border border-slate-600 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800">Sign out</button>
          </div>
        </div>
      </div>
    );
  }

  if (sentOn) {
    const unread = unreadOf({ 'way to what is shared with you': sharedPlace });
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bark-900)] p-6 text-slate-100">
        {unread ? <ReadFailed unread={unread} /> : <p role="status" className="text-sm text-slate-300">Opening what is shared with you…</p>}
      </div>
    );
  }

  if (placement.data && !placement.data.servesTenants && joining && user) {
    return <JoinProject code={joining} user={user} onSignOut={() => void handleLogout()} />;
  }

  if (placement.data && !placement.data.servesTenants && projectsOnPage && placement.data.instance) {
    return (
      <Standalone
        width="medium"
        title="Shared with you"
        about="What people have invited you to."
        foot={(
          <>
            <a href={INSTANCE_GO_URL} className="underline underline-offset-2 hover:text-slate-200">Your own Koala</a>
            <button type="button" onClick={() => void handleLogout()} className="cursor-pointer underline underline-offset-2 hover:text-slate-200">Sign out</button>
          </>
        )}
      >
        <Launcher refused={turnedAway} headed={false} />
      </Standalone>
    );
  }

  if (placement.data && !placement.data.servesTenants && accountPage) {
    return <AccountPage />;
  }

  if (placement.data && !placement.data.servesTenants && removalPage) {
    return <RemoveAccountPage onRemoved={() => setUser(null)} />;
  }

  if (placement.data && !placement.data.servesTenants && adminPage) {
    return <RootAdmin section={location.pathname === '/dependencies' ? 'dependencies' : location.pathname === '/mail' ? 'mail' : location.pathname === '/monitoring' ? 'monitoring' : undefined} onLogout={handleLogout} />;
  }

  if (placement.data && !placement.data.servesTenants) {
    return <NoInstance hasInstance={Boolean(placement.data.instance)} unreachableSince={placement.data.instance?.unreachableSince} signInWaiting={placement.data.instance?.signInWaiting} onLogout={handleLogout} projectsOn={<Launcher refused={turnedAway} goStraight={!placement.data.instance} />} />;
  }

  const isFullBleed = ['/chat', '/projects', '/agents'].some((prefix) => location.pathname.startsWith(prefix));

  const shellContext: ShellContext = {
    clusters,
    deployments,
    appsRead: deploymentsRead.isSuccess && !deploymentsRead.isFetching,
    providers,
    deployApp: (payload) => deployApp.mutate(payload),
    openClusterLogs: setClusterLogs,
  };

  return (
    <div className={`h-screen max-h-screen bg-[var(--bark-900)] canopy text-slate-100 flex ${phone ? 'flex-col' : ''} font-sans overflow-hidden`}>
      {phone
        ? <header className="flex flex-none items-center gap-2 border-b border-[var(--bark-600)] bg-[var(--bark-800)] px-3.5 py-2.5"><Brand size={24} /></header>
        : <Sidebar onLogout={handleLogout} />}
      {tenant && location.pathname !== '/home' && <PendingApprovals />}

      {showsMore && <More onSignOut={handleLogout} />}
      <main hidden={showsMore} className={`flex-1 min-w-0 min-h-0 ${phone ? '' : 'h-full'} ${isFullBleed ? 'p-0 overflow-hidden' : `${phone ? 'p-4' : 'p-10'} overflow-y-auto`} relative flex flex-col`}>
        {tenant && shellUnread && <ReadFailed unread={shellUnread} className="border-b border-[var(--bark-700)] px-4 py-2" />}
        <ShellContextInstance.Provider value={shellContext}>
          <Outlet />
        </ShellContextInstance.Provider>
      </main>
      {phone && <PhoneBar />}

      {confirmDestroy && (
        <div className="fixed inset-0 bg-red-950/40 backdrop-blur-md flex items-center justify-center p-6 z-[70]">
           <div className={`bg-slate-900 border-2 ${confirmDestroy.isAbort ? 'border-amber-500/30' : 'border-red-500/30'} rounded-3xl p-10 w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-200`}>
             <div className="flex justify-center mb-6">
               <div className={`p-4 ${confirmDestroy.isAbort ? 'bg-amber-500/10' : 'bg-red-500/10'} rounded-full`}>
                 <AlertTriangle className={confirmDestroy.isAbort ? 'text-amber-500' : 'text-red-500'} size={40} />
               </div>
             </div>
             <h3 className="text-2xl font-bold text-center mb-2">{confirmDestroy.isAbort ? 'Abort the deploy' : 'Confirm Destruction'}</h3>
             <p className="text-slate-400 text-center text-sm mb-6 leading-relaxed">
               {confirmDestroy.isAbort
                 ? <>Are you sure you want to abort deploying <strong>{confirmDestroy.name}</strong>? Active Temporal workflows will be terminated and partial infrastructure will be cleaned up.</>
                 : <>Are you absolutely sure you want to destroy <strong>{confirmDestroy.name}</strong>?</>}
             </p>
             {destroyingModel && (
               <label className="flex items-start gap-3 rounded-xl border border-slate-700/70 bg-slate-950/60 p-3.5 mb-6 text-left cursor-pointer">
                 <input
                   type="checkbox"
                   checked={removeModel}
                   onChange={(e) => setRemoveModelFor(e.target.checked ? confirmDestroy.id : null)}
                   className="mt-0.5 rounded border-slate-600 bg-slate-900 text-red-500 focus:ring-red-500"
                 />
                 <span className="text-xs text-slate-300 leading-relaxed">
                   Also remove downloaded model (<span className="font-mono text-slate-100">{destroyingModel}</span>) from the machine&apos;s cache
                   <span className="block text-[11px] text-slate-500 mt-1">
                     Kept by default so redeploying will not re-download it. Kept automatically if another app on the same machine uses it.
                   </span>
                 </span>
               </label>
             )}
             <div className="flex gap-4">
               <button onClick={() => { setRemoveModelFor(null); setConfirmDestroy(null); }} className="flex-1 bg-slate-800 py-3 rounded-xl font-bold hover:bg-slate-700 transition-all cursor-pointer">Cancel</button>
               <button
                 onClick={() => destroyResource.mutate({ id: confirmDestroy.id, removeModel: Boolean(destroyingModel && removeModel) })}
                 className={`flex-1 ${confirmDestroy.isAbort ? 'bg-amber-600 hover:bg-amber-500' : 'bg-red-600 hover:bg-red-500'} py-3 rounded-xl font-bold shadow-lg transition-all cursor-pointer flex items-center justify-center`}
               >
                 {destroyResource.isPending ? <Loader2 className="animate-spin" size={18} /> : (confirmDestroy.isAbort ? 'Abort & Teardown' : 'Confirm Delete')}
               </button>
             </div>
           </div>
        </div>
      )}

      {clusterLogs && <ClusterLogs key={clusterLogs} clusterId={clusterLogs} onClose={() => setClusterLogs(null)} />}



    </div>
  );
}
