import { isIPv4 } from 'node:net';
import type { Judged } from '@koala/engine-core/until';
import { lineSplitter } from './lines.js';

export type TailscaleState =
  | { answering: false; why: string }
  | { answering: true; backend: string; addresses: string[]; online: boolean };

export interface Notice {
  State?: number;
  InitialStatus?: { BackendState?: string; Self?: { TailscaleIPs?: string[] | null; Online?: boolean } };
  SelfChange?: { Addresses?: string[] | null; Online?: boolean };
}

type Heard = Extract<TailscaleState, { answering: true }>;

export const NOTHING_HEARD: Heard = { answering: true, backend: 'NoState', addresses: [], online: false };

export const TAILSCALED_FAILED = 'tailscaled failed to start: journalctl -u tailscaled says why';

const BACKEND_STATES = ['NoState', 'InUseOtherUser', 'NeedsLogin', 'NeedsMachineAuth', 'Stopped', 'Starting', 'Running'];
const WILL_NOT_JOIN = new Set(['NeedsLogin', 'NeedsMachineAuth', 'Stopped']);
const KEY_NOT_TAKEN = new Set(['NeedsLogin', 'Stopped']);

const NOTICE_END = '}';

export function noticeSplitter(onNotice: (text: string) => void): { push(chunk: string): void } {
  let lines: string[] = [];
  const splitter = lineSplitter((line) => {
    if (lines.length === 0 && line.trim() === '') return;
    lines.push(line);
    if (line !== NOTICE_END) return;
    const text = lines.join('\n');
    lines = [];
    onNotice(text);
  });
  return { push: (chunk) => { splitter.push(chunk); } };
}

export function readNotice(text: string): { notice: Notice } | { unreadable: string } {
  try {
    return { notice: JSON.parse(text) as Notice };
  } catch (err) {
    return { unreadable: `Tailscale printed a notice Koala could not read: ${err instanceof Error ? err.message : String(err)}` };
  }
}

const bare = (address: string): string => address.split('/')[0] ?? address;

export function heardNotice(was: TailscaleState, notice: Notice): Heard {
  let state: Heard = was.answering ? was : NOTHING_HEARD;
  const status = notice.InitialStatus;
  if (status) {
    state = {
      answering: true,
      backend: status.BackendState ?? state.backend,
      addresses: (status.Self?.TailscaleIPs ?? []).map(bare),
      online: status.Self?.Online === true,
    };
  }
  if (notice.State !== undefined) state = { ...state, backend: BACKEND_STATES[notice.State] ?? `state ${notice.State}` };
  const self = notice.SelfChange;
  if (self) {
    state = {
      ...state,
      addresses: (self.Addresses ?? []).map(bare),
      online: self.Online === undefined ? state.online : self.Online,
    };
  }
  return state;
}

const unanswered = <R>(state: { why: string }, failed: boolean): Judged<R> => (failed ? { hopeless: TAILSCALED_FAILED } : { waiting: state.why });

export function tailscaleAnswers(state: TailscaleState, failed: boolean): Judged<true> {
  return state.answering ? { done: true } : unanswered(state, failed);
}

export const onlineWith = (server: string) => (state: TailscaleState, failed: boolean): Judged<true> => {
  if (!state.answering) return unanswered(state, failed);
  if (KEY_NOT_TAKEN.has(state.backend)) return { hopeless: `Tailscale is ${state.backend} after joining ${server}, so the key was not taken` };
  return state.online ? { done: true } : { waiting: `Tailscale is ${state.backend}, not yet online with ${server}` };
};

export function addressGiven(state: TailscaleState, failed: boolean): Judged<string> {
  if (!state.answering) return unanswered(state, failed);
  if (WILL_NOT_JOIN.has(state.backend)) return { hopeless: `Tailscale is ${state.backend}, so it will not join by itself; run the command from My Machines again` };
  const address = state.addresses.find((one) => isIPv4(one));
  return address ? { done: address } : { waiting: 'Tailscale has given this machine no address yet' };
}
