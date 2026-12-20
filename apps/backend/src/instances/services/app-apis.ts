import type { AppApiSetUp } from '../../infrastructure/index.js';
import { immichApi } from './immich-api.js';

export type AppHttp = (path: string, init?: RequestInit) => Promise<Response>;

export interface AppAdmin {
  password?: string | undefined;
  apiKey?: string | undefined;
}

export interface AppApiAdapter {
  setUp(http: AppHttp, given: AppApiSetUp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void>;
  removeForGood(http: AppHttp, apiKey: string, sub: string): Promise<void>;
}

export const APP_APIS: Readonly<Record<string, AppApiAdapter>> = {
  immich: immichApi,
};
