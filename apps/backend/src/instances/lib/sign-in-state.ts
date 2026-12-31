import type { RevokedBecause } from '../../platform/index.js';

export interface AccessEnded {
  why: RevokedBecause;
  projectId?: string | undefined;
  appId?: string | undefined;
  left?: true | undefined;
  signIn?: undefined;
}

export interface OneSignInEnded {
  signIn: string;
  why?: undefined;
}

export type LogoutDelivery = (AccessEnded | OneSignInEnded) & {
  id: string;
  clientId: string;
  url: string;
  subject: string;
  revokedAt: string;
  attempts?: number | undefined;
  lastError?: string | undefined;
  lastTriedAt?: string | undefined;
};
