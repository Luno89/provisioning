import type { AppApiSetUp } from '../../infrastructure/index.js';
import { audiobookshelfApi } from './audiobookshelf-api.js';

export type AppHttp = (path: string, init?: RequestInit) => Promise<Response>;

export interface AppAdmin {
  password?: string | undefined;
  apiKey?: string | undefined;
}

export interface AppPerson {
  sub: string;
  email: string;
}

export interface AppApiAdapter {
  setUp(http: AppHttp, given: AppApiSetUp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void>;
  endSessions(http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[]): Promise<void>;
  disable(http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[]): Promise<void>;
  admit(http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[], role: string | readonly string[]): Promise<void>;
}

export const APP_APIS: Readonly<Record<string, AppApiAdapter>> = {
  audiobookshelf: audiobookshelfApi,
};
