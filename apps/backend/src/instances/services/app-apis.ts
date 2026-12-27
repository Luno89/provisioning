import type { AppApiSetUp } from '../../infrastructure/index.js';
import type { AppSession } from '../lib/app-session-page.js';
import { audiobookshelfApi } from './audiobookshelf-api.js';
import { immichApi } from './immich-api.js';
import { navidromeApi } from './navidrome-api.js';

export type AppHttp = (path: string, init?: RequestInit) => Promise<Response>;

export interface AppAdmin {
  password?: string | undefined;
  apiKey?: string | undefined;
}

export interface AppPerson {
  sub: string;
  email?: string | undefined;
  formerEmails?: readonly string[] | undefined;
  everyEmailKept?: true | undefined;
  account?: string | undefined;
  password?: string | undefined;
  sharedEmails?: readonly string[] | undefined;
  othersAccounts?: readonly string[] | undefined;
}

export type AccountFound = string | undefined;

export type AccountReach = (http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[]) => Promise<AccountFound | void>;

interface AccountSteps {
  endSessions?: AccountReach;
  disable?: AccountReach;
  removeForGood?: AccountReach;
}

export interface AppApiAdapter extends AccountSteps {
  setUp(http: AppHttp, given: AppApiSetUp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void>;
  admit?: (http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[], role: string | readonly string[]) => Promise<AccountFound | void>;
}

export interface HeldAccount {
  account?: string | undefined;
  password?: string | undefined;
}

export interface AccountAppAdapter extends AccountSteps {
  takeOver(http: AppHttp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void>;
  handOver(http: AppHttp, adminPassword: string, person: AppPerson, role: string | readonly string[], keep: (held: HeldAccount) => Promise<void>): Promise<AppSession>;
}

export type AppAdapter = AppApiAdapter | AccountAppAdapter;

export const makesAccounts = (adapter: AppAdapter): adapter is AccountAppAdapter => 'handOver' in adapter;

export const APP_APIS: Readonly<Record<string, AppAdapter>> = {
  audiobookshelf: audiobookshelfApi,
  immich: immichApi,
  navidrome: navidromeApi,
};
