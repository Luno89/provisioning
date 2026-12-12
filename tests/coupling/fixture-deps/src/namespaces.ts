import type { temporal } from '@temporalio/proto';

export const namespaceOf = (service: temporal.api.workflowservice.v1.WorkflowService) => service.describeNamespace({ namespace: 'default' });
