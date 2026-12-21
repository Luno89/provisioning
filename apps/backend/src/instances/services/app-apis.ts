import type { AppApiSetUp } from '../../infrastructure/index.js';
import { audiobookshelfApi } from './audiobookshelf-api.js';
import { immichApi } from './immich-api.js';

export type AppHttp = (path: string, init?: RequestInit) => Promise<Response>;

export interface AppAdmin {
  password?: string | undefined;
  apiKey?: string | undefined;
}

export interface AppPerson {
  sub: string;
  email?: string | undefined;
}

export type AccountReach = (http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[]) => Promise<void>;

export interface AppApiAdapter {
  setUp(http: AppHttp, given: AppApiSetUp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void>;
  endSessions?: AccountReach;
  disable?: AccountReach;
  admit?: (http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[], role: string | readonly string[]) => Promise<void>;
  removeForGood?: AccountReach;
}

export const APP_APIS: Readonly<Record<string, AppApiAdapter>> = {
  audiobookshelf: audiobookshelfApi,
  immich: immichApi,
};
