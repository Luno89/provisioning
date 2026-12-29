import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, X } from 'lucide-react';
import {
  installMachineAdapter, localAgentKeys, setMachineAgentSignIn, setMachineAgents,
  type AgentSignInMethod, type LocalAgentDevice, type MachineAgent, type MachineAgentState,
} from '../api';
import { errorMessage } from '../../../api/client';

const STATE_LABEL: Record<MachineAgentState, string> = {
  checking: 'checking…',
  ready: 'ready',
  'needs-adapter': 'needs its adapter',
  'not-answering': 'not answering',
  refused: 'refused',
};

const STATE_STYLE: Record<MachineAgentState, string> = {
  checking: 'text-slate-400 bg-slate-500/10 border-slate-500/20',
  ready: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
  'needs-adapter': 'text-amber-400 bg-amber-500/10 border-amber-500/20',
  'not-answering': 'text-red-400 bg-red-500/10 border-red-500/20',
  refused: 'text-red-400 bg-red-500/10 border-red-500/20',
};

const AGENT_ID = /^[a-z][a-z0-9-]{0,39}$/;

function SignInChoice({ device, agent, methods }: { device: LocalAgentDevice; agent: MachineAgent; methods: AgentSignInMethod[] }) {
  const qc = useQueryClient();
  const chosen = device.agentSignIns[agent.id];
  const choose = useMutation({
    mutationFn: (method: string) => setMachineAgentSignIn(device.id, agent.id, method),
    onSuccess: () => qc.invalidateQueries({ queryKey: localAgentKeys.list() }),
  });
  const title = agent.name ?? agent.title;
  return (
    <div className="mt-1">
      <label className="flex items-center gap-2 text-[11px] text-slate-400">
        <span>Signs in with</span>
        <select
          aria-label={`How ${title} signs in`}
          value={chosen ?? ''}
          disabled={choose.isPending}
          onChange={(e) => { if (e.target.value) choose.mutate(e.target.value); }}
          className="bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200 focus:outline-none focus:border-blue-500"
        >
          {!chosen && <option value="">{agent.noSession ? 'choose…' : 'as it is signed in already'}</option>}
          {methods.map((method) => <option key={method.id} value={method.id}>{method.name}</option>)}
        </select>
      </label>
      {!chosen && agent.noSession && <div className="text-[11px] text-amber-300/90 mt-1">Choose how {title} signs in on {device.name}: it runs nothing until you do.</div>}
      {choose.isError && <div className="text-[11px] text-red-400 mt-1">{errorMessage(choose.error) || 'Could not keep that choice.'}</div>}
    </div>
  );
}

function AgentRow({ device, agent }: { device: LocalAgentDevice; agent: MachineAgent }) {
  const qc = useQueryClient();
  const install = useMutation({
    mutationFn: () => installMachineAdapter(device.id, agent.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: localAgentKeys.list() }),
  });
  const removeByHand = useMutation({
    mutationFn: () => setMachineAgents(device.id, device.manualAgents.filter((entry) => entry.id !== agent.id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: localAgentKeys.list() }),
  });
  return (
    <li className="py-2 border-t border-slate-700/40 first:border-t-0">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm text-slate-200">{agent.name ?? agent.title}</span>
        {agent.version && <span className="text-[10px] font-mono text-slate-500">{agent.version}</span>}
        <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${STATE_STYLE[agent.state]}`}>{STATE_LABEL[agent.state]}</span>
        {agent.source === 'by-hand' && <span className="text-[10px] text-slate-500">added by hand</span>}
        <span className="flex-1" />
        {agent.state === 'needs-adapter' && (
          <button
            onClick={() => install.mutate()}
            disabled={install.isPending || !device.online}
            title={device.online ? `Install ${agent.adapter} on ${device.name}` : `${device.name} is not connected`}
            className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-500 text-white text-[11px] font-bold transition-colors"
          >
            {install.isPending ? <Loader2 className="animate-spin" size={12} /> : `Install ${agent.title}`}
          </button>
        )}
        {agent.source === 'by-hand' && (
          <button onClick={() => removeByHand.mutate()} disabled={removeByHand.isPending} className="text-slate-600 hover:text-red-400 transition-colors" title="Remove this agent">
            <X size={13} />
          </button>
        )}
      </div>
      {agent.command && <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">{[agent.command, ...(agent.args ?? [])].join(' ')}</div>}
      {agent.reason && agent.state !== 'ready' && agent.state !== 'refused' && <div className="text-[11px] text-slate-400 mt-1">{agent.reason}</div>}
      {agent.noSession && (
        <div className="text-[11px] text-amber-300/90 mt-1 whitespace-pre-wrap">
          No models — could not open a session: {agent.noSession}
        </div>
      )}
      {agent.signIn && agent.signIn.length > 0 && <SignInChoice device={device} agent={agent} methods={agent.signIn} />}
      {install.data && (
        <pre className={`text-[10px] mt-2 p-2 rounded bg-slate-950 border whitespace-pre-wrap ${install.data.ok ? 'border-slate-800 text-slate-400' : 'border-red-500/30 text-red-300'}`}>
          {install.data.ok ? 'Installed. Looking for it again…\n' : 'The install did not work:\n'}{install.data.output}
        </pre>
      )}
      {install.isError && <div className="text-[11px] text-red-400 mt-1">{errorMessage(install.error) || 'Could not install it.'}</div>}
    </li>
  );
}

function RunsNone({ device, why }: { device: LocalAgentDevice; why: string }) {
  const qc = useQueryClient();
  const look = useMutation({
    mutationFn: () => setMachineAgents(device.id, device.manualAgents),
    onSuccess: () => qc.invalidateQueries({ queryKey: localAgentKeys.list() }),
  });
  return (
    <div role="alert" className="text-[11px] text-red-300 mb-1">
      <p className="break-words">{device.name} runs no coding agents and no commands for Koala: {why}</p>
      <button
        onClick={() => look.mutate()}
        disabled={look.isPending || !device.online}
        title={device.online ? undefined : `${device.name} is not connected`}
        className="mt-1 text-blue-400 hover:text-blue-300 disabled:text-slate-500"
      >
        Check again
      </button>
      {look.isError && <p className="text-red-400">{errorMessage(look.error) || 'Could not ask it to look again.'}</p>}
    </div>
  );
}

function AddByHand({ device }: { device: LocalAgentDevice }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('');
  const [title, setTitle] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [signInFolder, setSignInFolder] = useState('');
  const add = useMutation({
    mutationFn: () => setMachineAgents(device.id, [
      ...device.manualAgents.filter((entry) => entry.id !== id.trim()),
      { id: id.trim(), ...(title.trim() ? { title: title.trim() } : {}), command: command.trim(), args: args.split(/\s+/).filter(Boolean), ...(signInFolder.trim() ? { signInFolder: signInFolder.trim() } : {}) },
    ]),
    onSuccess: () => {
      setOpen(false); setId(''); setTitle(''); setCommand(''); setArgs(''); setSignInFolder('');
      void qc.invalidateQueries({ queryKey: localAgentKeys.list() });
    },
  });
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="mt-2 text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1">
        <Plus size={12} /> Add an agent by hand
      </button>
    );
  }
  const input = 'bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500';
  return (
    <div className="mt-3 space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input aria-label="Agent id" value={id} onChange={(e) => setId(e.target.value)} placeholder="id, e.g. antigravity" className={input} />
        <input aria-label="Agent name" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="name, e.g. Antigravity" className={input} />
        <input aria-label="Command" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="command, e.g. /opt/agy/agy_acp_server.par" className={`${input} sm:col-span-2 font-mono`} />
        <input aria-label="Arguments" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="arguments, e.g. --uid=" className={`${input} sm:col-span-2 font-mono`} />
        <input aria-label="Sign-in folder" value={signInFolder} onChange={(e) => setSignInFolder(e.target.value)} placeholder="the folder it signs in from, e.g. ~/.agy" className={`${input} sm:col-span-2 font-mono`} />
      </div>
      <p className="text-[11px] text-slate-500">The agent sees no other folder of yours but the project it works on, so name the one that keeps its sign-in if it has one.</p>
      <div className="flex items-center gap-2">
        <button
          onClick={() => add.mutate()}
          disabled={add.isPending || !AGENT_ID.test(id.trim()) || !command.trim()}
          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-500 text-white text-[11px] font-bold transition-colors"
        >
          {add.isPending ? <Loader2 className="animate-spin" size={12} /> : 'Add it'}
        </button>
        <button onClick={() => setOpen(false)} className="text-[11px] text-slate-500 hover:text-slate-300">Cancel</button>
        {add.isError && <span className="text-[11px] text-red-400">{errorMessage(add.error) || 'Could not add it.'}</span>}
      </div>
    </div>
  );
}

export default function MachineAgents({ device }: { device: LocalAgentDevice }) {
  return (
    <div className="mt-3 pl-6">
      <div className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Coding agents</div>
      {device.agentsRefused && <RunsNone device={device} why={device.agentsRefused} />}
      {device.agentsNotSetUp && (
        <p role="alert" className="text-[11px] text-amber-300 mb-1">
          The coding agents are not set up: {device.agentsNotSetUp}. Running the command that adds {device.name} again sets them up.
        </p>
      )}
      {device.agents.length > 0 && <ul>{device.agents.map((agent) => <AgentRow key={agent.id} device={device} agent={agent} />)}</ul>}
      {device.agents.length === 0 && !device.agentsNotSetUp && (
        <p className="text-[11px] text-slate-500">
          {device.agentsAt ? 'None found on this machine.' : device.online ? 'Looking…' : 'It has not said yet: it looks when it connects.'}
        </p>
      )}
      <AddByHand device={device} />
    </div>
  );
}
