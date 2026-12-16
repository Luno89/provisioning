export const historyGrpcError = (details: string): Error => Object.assign(
  new Error('Failed to get Workflow execution history'),
  { name: 'ServiceError', cause: Object.assign(new Error(`14 UNAVAILABLE: ${details}`), { code: 14, details }) },
);
