import { signInSummaryOf } from './sign-in-spec.js';

export type AppSsoMode = 'oidc' | 'edge-only' | 'app-own' | 'none';

export interface AppSsoDescriptor {
  mode: AppSsoMode;
  label: string;
  description: string;
  automatic: boolean;
}

export function appSsoOf(appType: string | undefined): AppSsoDescriptor {
  return signInSummaryOf(appType);
}
