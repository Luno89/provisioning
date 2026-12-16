import { mkdir } from 'fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { agentsNotSetUp, configFile, loadMachineConfig } from './machine-config.js';
import { heldMachineKey } from './machine-key.js';
import { linkToRoot } from './root-link.js';
import { systemDeps } from './agent-discovery.js';
import { probeAcp } from './acp-session.js';
import { installAgent } from './agent-install.js';
import { setUpAgents, type AdapterChoice } from './agent-setup.js';
import { askFolder, askNoByDefault, askOnTerminal } from './terminal-ask.js';
import { localCommands } from '@koala/provision';
import { localJoinHost, stopsOnCtrlC, stopsOnSignals } from './join/host.js';
import { runJoin } from './join/join.js';
import { ExternalAgentSessions } from './external-agents.js';
import { startWork, type AgentPlace } from './agent-work.js';
import { IdleGate } from './idle-gate.js';
import { whenRootNamesKoala } from './koala-access.js';
import { forgetThisMachine, meshIp, removeThisMachine, rootRemoval, startOver, stopThisMachine } from './machine-removal.js';
import { hostCluster, metricsClientInto, onMachine, startIfWanted } from './machine-cluster.js';
import { MODEL_CACHE_ROOT } from '@koala/engine-core/downloaded-models';
import { installNoteFile, installNotesAt, koalaPlacements, ownValuesFile } from './koala-install.js';
import { useDependencyHttp } from '@koala/engine-core/http';
import { machineClientOf } from '@koala/engine-core/root-client';
import { serviceManagerOf } from './self-update.js';
import { ownBundle, ownVersion, readCgroup } from './agent-bundle.js';
import { agentLog } from './agent-log.js';

const AGENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OWN_BUNDLE = ownBundle(AGENT_DIR);

const machineBusy = new IdleGate();
const machineCluster = hostCluster(meshIp, { machineRoot: process.env.KOALA_MACHINE_ROOT || '/' });

const say = agentLog;

const helmBinary = (env: NodeJS.ProcessEnv = process.env) => path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'koala', 'bin', 'helm');


const removeHere = () => removeThisMachine(machineCluster, () => forgetThisMachine(say), say);

const removeHereAndStop = async (): Promise<void> => {
  await removeHere();
  await stopThisMachine(say);
};

const thisComputer = (service: ReturnType<typeof serviceManagerOf>): AgentPlace => ({
  agentDir: AGENT_DIR,
  modelCacheRoot: onMachine(process.env.KOALA_MACHINE_ROOT || '/')(MODEL_CACHE_ROOT),
  ownBundle: OWN_BUNDLE,
  service,
  cluster: machineCluster,
  gate: machineBusy,
  discovery: (rootDir) => systemDeps(rootDir, probeAcp, process.env.PATH),
  install: installAgent,
  agentsNotSetUp: () => agentsNotSetUp(),
  startDeviceWorker: async (options) => (await import('./engine-worker.js')).startMachineWorker(options),
  onStop: (stop) => { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop); },
  exit: (code) => process.exit(code),
});

async function main() {
  const config = await loadMachineConfig();
  const { rootUrl, rootDir } = config;
  await mkdir(rootDir, { recursive: true });
  const service = serviceManagerOf(process.platform, process.env, await readCgroup());
  void startIfWanted(machineCluster, say).catch((err: Error) => say(`this machine's cluster could not start again: ${err.message}`));
  let sessionsOf: ExternalAgentSessions | undefined;
  let working: { url: string; again: () => void } | undefined;
  const client = await heldMachineKey(configFile(), (key) => machineClientOf({ rootUrl, deviceId: config.deviceId, key }));
  const placements = koalaPlacements({ cluster: machineCluster, gate: machineBusy, notes: installNotesAt(installNoteFile()), helm: helmBinary(), fetch, token: () => client.token(), say, ownValues: ownValuesFile() });
  const removal = rootRemoval({ remove: removeHere, stop: () => stopThisMachine(say), closing: () => sessionsOf?.closeAll() ?? Promise.resolve(), say });
  void removal.stopped.then(() => process.exit(0));
  linkToRoot({
    rootUrl,
    client,
    meshIp,
    say,
    ...removal,
    onPlaceKoala: (raw) => placements.place(raw),
    onStopKoala: (raw) => { void placements.stop(raw); },
    onConnect: () => { void placements.connected(); },
    onReplaceKey: async (offer) => {
      await client.replaceKey(offer);
      await metricsClientInto(machineCluster);
    },
    onKoala: (koala) => {
      const now = whenRootNamesKoala(working, koala.url);
      if (now === 'start') {
        working = startWork(thisComputer(service), config, koala, client, (sessions) => { sessionsOf = sessions; });
        return;
      }
      if (now === 'again') {
        working?.again();
        return;
      }
      say(`this machine's Koala is now at ${koala.url}`);
      if (service) process.exit(0);
      say('start the agent again to work for it there');
    },
  });
}

async function setUpAgentsIn(choice: AdapterChoice, rootDir: string, agentPath: string): Promise<void> {
  await setUpAgents(choice, { discovery: systemDeps(rootDir, probeAcp, agentPath), install: installAgent }, {
    ok: (line) => console.log(`  \x1b[32m✓\x1b[0m ${line}`),
    note: (line) => console.log(`  • ${line}`),
    fail: (line) => console.log(`  \x1b[31m✗\x1b[0m ${line}`),
    ask: askOnTerminal,
  });
}

async function joinHere(args: string[]): Promise<number> {
  const env = process.env;
  const commands = localCommands(env);
  const user = os.userInfo();
  const group = (await commands.run({ command: 'id', args: ['-gn'] }, { line: () => undefined })).stdout.trim();
  return runJoin(args, {
    host: localJoinHost({ env, machineRoot: env.KOALA_MACHINE_ROOT || '/', user: { uid: user.uid, name: user.username, group, home: os.homedir() }, hostname: os.hostname() }),
    commands,
    terminal: process.stdout,
    ask: { yesNo: askNoByDefault, text: askFolder },
    agentDir: AGENT_DIR,
    node: process.execPath,
    setUpAgents: setUpAgentsIn,
    onInterrupt: stopsOnCtrlC,
    onStop: stopsOnSignals,
  });
}

function sayVersion(): Promise<void> {
  console.log(JSON.stringify({ bundle: OWN_BUNDLE ?? null, version: ownVersion(AGENT_DIR) ?? null }));
  return Promise.resolve();
}

useDependencyHttp();
const command = process.argv[2];
if (command === 'join') {
  joinHere(process.argv.slice(3)).then((code) => process.exit(code), (err: Error) => {
    console.error(`  stopped: ${err.message}`);
    process.exit(1);
  });
} else {
  const ONCE = ['version', 'remove', 'start-over'];
  const started = command === 'version' ? sayVersion() : command === 'remove' ? removeHereAndStop() : command === 'start-over' ? startOver(machineCluster, say) : main();
  started.then(() => {
    if (ONCE.includes(command ?? '')) process.exit(0);
  }, (err: Error) => {
    console.error(`[koala-local-agent] fatal: ${err.message}`);
    process.exit(1);
  });
}
