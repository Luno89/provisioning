export const WITHDRAWN_APP_TYPES: Readonly<Record<string, string>> = { minio: 'MinIO' };

export const withdrawnLabel = (appType: string | undefined): string | undefined =>
  (appType && Object.hasOwn(WITHDRAWN_APP_TYPES, appType) ? WITHDRAWN_APP_TYPES[appType] : undefined);

export function withdrawnAppRefusal(appType: string | undefined): string | undefined {
  const label = withdrawnLabel(appType);
  return label ? `${label} is no longer an app Koala deploys: a ${label} app you already run can still be removed, and Koala keeps your files in its own store` : undefined;
}

export const KOALA_STORE_BINDING = 'koala-store';

export const withdrawnBindingProblem = (wanted: string, label: string): string =>
  `"${wanted}" is a ${label} app, which Koala no longer deploys or binds: bind ${KOALA_STORE_BINDING}, Koala's own store, instead.`;

export const withdrawnBindingReason = (projectName: string, appName: string, label: string): string =>
  `${projectName} is bound to ${appName}, a ${label} app Koala no longer deploys: bind ${KOALA_STORE_BINDING}, Koala's own store, in its place, or its next deploy is refused`;

export interface WithdrawnBinding {
  projectId: string;
  projectName: string;
  appId: string;
  appName: string;
  reason: string;
}
