import * as grpc from '@grpc/grpc-js';
import { Connection, WorkflowClient } from '@temporalio/client';
import { temporal } from '@temporalio/proto';
import { afterEach, describe, expect, it } from 'vitest';
import { DependencyStates } from '../services/DependencyStates.js';
import { thrownFor } from './dependencies.js';
import { closedWith } from './workflow-close.js';

const servers: grpc.Server[] = [];
const connections: Connection[] = [];

afterEach(async () => {
  for (const conn of connections.splice(0)) await conn.close();
  for (const server of servers.splice(0)) server.forceShutdown();
});

async function maxAgeTemporalServer(onHistory: (attempt: number, respond: (err: grpc.ServiceError | null, body?: Buffer) => void) => void): Promise<string> {
  const server = new grpc.Server({ 'grpc.max_connection_age_ms': 150, 'grpc.max_connection_age_grace_ms': 50 });
  servers.push(server);
  let attempts = 0;
  const encode = (buf: Buffer) => buf;
  const decode = (buf: Buffer) => buf;
  server.addService(
    {
      getSystemInfo: {
        path: '/temporal.api.workflowservice.v1.WorkflowService/GetSystemInfo',
        requestStream: false,
        responseStream: false,
        requestSerialize: encode,
        requestDeserialize: decode,
        responseSerialize: encode,
        responseDeserialize: decode,
      },
      getWorkflowExecutionHistory: {
        path: '/temporal.api.workflowservice.v1.WorkflowService/GetWorkflowExecutionHistory',
        requestStream: false,
        responseStream: false,
        requestSerialize: encode,
        requestDeserialize: decode,
        responseSerialize: encode,
        responseDeserialize: decode,
      },
      describeWorkflowExecution: {
        path: '/temporal.api.workflowservice.v1.WorkflowService/DescribeWorkflowExecution',
        requestStream: false,
        responseStream: false,
        requestSerialize: encode,
        requestDeserialize: decode,
        responseSerialize: encode,
        responseDeserialize: decode,
      },
    },
    {
      getSystemInfo: (_call: grpc.ServerUnaryCall<Buffer, Buffer>, cb: grpc.sendUnaryData<Buffer>) => cb(null, Buffer.alloc(0)),
      getWorkflowExecutionHistory: (_call: grpc.ServerUnaryCall<Buffer, Buffer>, cb: grpc.sendUnaryData<Buffer>) => {
        attempts += 1;
        onHistory(attempts, cb);
      },
      describeWorkflowExecution: (_call: grpc.ServerUnaryCall<Buffer, Buffer>, cb: grpc.sendUnaryData<Buffer>) => {
        const body = temporal.api.workflowservice.v1.DescribeWorkflowExecutionResponse.encode({
          workflowExecutionInfo: {
            execution: { workflowId: 'provision-machine-desk', runId: 'run-1' },
            type: { name: 'AgentRunWorkflow' },
            startTime: { nanos: 0 },
            status: temporal.api.enums.v1.WorkflowExecutionStatus.WORKFLOW_EXECUTION_STATUS_COMPLETED,
            taskQueue: 'koala-engine',
          },
        }).finish();
        cb(null, Buffer.from(body));
      },
    },
  );
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, bound) => (err ? reject(err) : resolve(bound))),
  );
  return `127.0.0.1:${port}`;
}

describe('following a workflow through a server max connection age GOAWAY', () => {
  it('re-opens on a fresh connection when the gRPC server retires the aged connection, without marking Temporal down', async () => {
    const completedHistory = Buffer.from(
      temporal.api.workflowservice.v1.GetWorkflowExecutionHistoryResponse.encode({
        history: {
          events: [{ workflowExecutionCompletedEventAttributes: {} }],
        },
      }).finish(),
    );
    let attempts = 0;
    const address = await maxAgeTemporalServer((attempt, respond) => {
      attempts = attempt;
      if (attempt === 1) return;
      respond(null, completedHistory);
    });
    const connection = Connection.lazy({ address, interceptors: [] });
    connections.push(connection);
    await connection.ensureConnected();
    const client = new WorkflowClient({ connection, namespace: 'default' });
    const states = new DependencyStates({ process: 'backend', described: ['temporal'], log: () => undefined });
    try {
      const closed = await closedWith(client.getHandle('provision-machine-desk')).catch((err: unknown) => {
        throw thrownFor(states, 'temporal', err);
      });
      expect(closed).toEqual({ as: 'COMPLETED' });
      expect(attempts).toBe(2);
      expect(states.stateOf('temporal')).toEqual({ state: 'answering' });
    } finally {
      states.stop();
    }
  });
});
