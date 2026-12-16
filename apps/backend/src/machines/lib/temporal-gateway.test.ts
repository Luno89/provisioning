import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { temporal } from '@temporalio/proto';
import { frame, gatewayCallOf, gatewayDecision, handedWorkflowOf, MessageTooLarge, sealedPollAnswer, TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES, unframe, unsealToken, withBytesField } from './temporal-gateway.js';
import { wireFields } from './protobuf-wire.js';
import { TEMPORAL_SETUP_QUERY } from '@koala/engine-core/temporal-setup';

const anyOf = (kind: unknown): unknown => expect.any(kind);

const ws = temporal.api.workflowservice.v1;
const bytes = (encoded: { finish(): Uint8Array }): Buffer => Buffer.from(encoded.finish());
const machine = { deviceId: 'd1', namespace: 'default', keys: ['the-key'] };

describe('what a machine may ask Temporal', () => {
  it('names only the calls an activity worker makes', () => {
    expect(gatewayCallOf('/temporal.api.workflowservice.v1.WorkflowService/PollActivityTaskQueue')).toBe('PollActivityTaskQueue');
    for (const path of ['/temporal.api.workflowservice.v1.WorkflowService/ListOpenWorkflowExecutions', '/temporal.api.workflowservice.v1.WorkflowService/GetWorkflowExecutionHistory',
      '/temporal.api.workflowservice.v1.WorkflowService/SignalWorkflowExecution', '/temporal.api.workflowservice.v1.WorkflowService/StartWorkflowExecution',
      '/temporal.api.workflowservice.v1.WorkflowService/RespondActivityTaskCompletedById', '/temporal.api.workflowservice.v1.WorkflowService/RecordWorkerHeartbeat',
      '/temporal.api.operatorservice.v1.OperatorService/AddSearchAttributes']) {
      expect(gatewayCallOf(path), path).toBeUndefined();
    }
  });

  it('takes work only from the machine\'s own queue, in the instance\'s namespace', () => {
    const poll = (queue: string, namespace = 'default') => bytes(ws.PollActivityTaskQueueRequest.encode({ namespace, taskQueue: { name: queue }, identity: 'w' }));
    expect(gatewayDecision('PollActivityTaskQueue', poll('device-d1'), machine)).toEqual({ forward: poll('device-d1') });
    expect(gatewayDecision('PollActivityTaskQueue', poll('device-d2'), machine)).toEqual({ refused: 'a machine takes work only from its own queue, device-d1' });
    expect(gatewayDecision('PollActivityTaskQueue', poll('engine-queue'), machine)).toMatchObject({ refused: anyOf(String) });
    expect(gatewayDecision('PollActivityTaskQueue', poll('device-d1', 'other'), machine)).toEqual({ refused: 'a machine works only in the namespace default' });
    expect(gatewayDecision('DescribeNamespace', bytes(ws.DescribeNamespaceRequest.encode({ namespace: 'default' })), machine)).toMatchObject({ forward: anyOf(Buffer) });
    expect(gatewayDecision('GetSystemInfo', Buffer.alloc(0), machine)).toEqual({ forward: Buffer.alloc(0) });
  });

  it('lets a machine ask only whether Temporal is set up for Koala: the search attributes, and the one query that proves them, in its own namespace', () => {
    expect(gatewayCallOf('/temporal.api.operatorservice.v1.OperatorService/ListSearchAttributes')).toBe('ListSearchAttributes');
    expect(gatewayCallOf('/temporal.api.workflowservice.v1.WorkflowService/ListWorkflowExecutions')).toBe('ListWorkflowExecutions');
    expect(gatewayCallOf('/temporal.api.workflowservice.v1.WorkflowService/ListSearchAttributes')).toBeUndefined();
    const list = (query: string, namespace = 'default') => bytes(ws.ListWorkflowExecutionsRequest.encode({ namespace, query, pageSize: 1 }));
    expect(gatewayDecision('ListWorkflowExecutions', list(TEMPORAL_SETUP_QUERY), machine)).toEqual({ forward: list(TEMPORAL_SETUP_QUERY) });
    const listsNoWork = { refused: 'a machine asks Temporal only for its own work: it lists no workflows, only whether Temporal is set up for Koala' };
    expect(gatewayDecision('ListWorkflowExecutions', list(''), machine)).toEqual(listsNoWork);
    expect(gatewayDecision('ListWorkflowExecutions', list("KoalaOwner = 'u1'"), machine)).toEqual(listsNoWork);
    expect(gatewayDecision('ListWorkflowExecutions', list(`${TEMPORAL_SETUP_QUERY} OR KoalaOwner = 'u1'`), machine)).toEqual(listsNoWork);
    expect(gatewayDecision('ListWorkflowExecutions', list(TEMPORAL_SETUP_QUERY, 'other'), machine)).toEqual({ refused: 'a machine works only in the namespace default' });
    const attributes = (namespace: string) => bytes(temporal.api.operatorservice.v1.ListSearchAttributesRequest.encode({ namespace }));
    expect(gatewayDecision('ListSearchAttributes', attributes('default'), machine)).toEqual({ forward: attributes('default') });
    expect(gatewayDecision('ListSearchAttributes', attributes('other'), machine)).toEqual({ refused: 'a machine works only in the namespace default' });
  });

  it('refuses requests carrying duplicate protobuf fields so a second scalar cannot override the checked first value', () => {
    const smuggledQuery = Buffer.concat([
      bytes(ws.ListWorkflowExecutionsRequest.encode({ namespace: 'default', query: TEMPORAL_SETUP_QUERY })),
      bytes(ws.ListWorkflowExecutionsRequest.encode({ query: "KoalaOwner = 'other'" })),
    ]);
    expect(gatewayDecision('ListWorkflowExecutions', smuggledQuery, machine)).toEqual({ refused: 'a machine request may name query only once' });
    const smuggledNamespace = Buffer.concat([
      bytes(ws.PollActivityTaskQueueRequest.encode({ namespace: 'default', taskQueue: { name: 'device-d1' } })),
      bytes(ws.PollActivityTaskQueueRequest.encode({ namespace: 'other' })),
    ]);
    expect(gatewayDecision('PollActivityTaskQueue', smuggledNamespace, machine)).toEqual({ refused: 'a machine request may name namespace only once' });
    const smuggledQueue = Buffer.concat([
      bytes(ws.PollActivityTaskQueueRequest.encode({ namespace: 'default', taskQueue: { name: 'device-d1' } })),
      bytes(ws.PollActivityTaskQueueRequest.encode({ taskQueue: { name: 'engine-queue' } })),
    ]);
    expect(gatewayDecision('PollActivityTaskQueue', smuggledQueue, machine)).toEqual({ refused: 'a machine request may name task_queue only once' });
    const sealed = Buffer.from(ws.PollActivityTaskQueueResponse.decode(sealedPollAnswer(bytes(ws.PollActivityTaskQueueResponse.encode({ taskToken: Buffer.from('t') })), 'd1', 'the-key')).taskToken);
    const smuggledToken = Buffer.concat([
      bytes(ws.RespondActivityTaskCompletedRequest.encode({ namespace: 'default', taskToken: sealed })),
      bytes(ws.RespondActivityTaskCompletedRequest.encode({ taskToken: Buffer.from('forged') })),
    ]);
    expect(gatewayDecision('RespondActivityTaskCompleted', smuggledToken, machine)).toEqual({ refused: 'a machine request may name task_token only once' });
  });

  it('hands out a task sealed to the machine, and takes an answer only with that seal, forwarding Temporal\'s own token', () => {
    const token = Buffer.from('temporal-task-token');
    const answer = bytes(ws.PollActivityTaskQueueResponse.encode({ taskToken: token, workflowNamespace: 'default', activityId: '7', attempt: 2 }));
    const sealed = sealedPollAnswer(answer, 'd1', 'the-key');
    const handed = ws.PollActivityTaskQueueResponse.decode(sealed);
    expect([handed.activityId, handed.attempt, handed.workflowNamespace]).toEqual(['7', 2, 'default']);
    const handedToken = Buffer.from(handed.taskToken);
    expect(unsealToken(handedToken, 'd1', ['the-key'])).toEqual(token);
    expect(unsealToken(handedToken, 'd2', ['the-key'])).toBeUndefined();

    const complete = (taskToken: Buffer) => bytes(ws.RespondActivityTaskCompletedRequest.encode({ taskToken, namespace: 'default', identity: 'w', result: { payloads: [{ data: Buffer.from('ok') }] } }));
    const decided = gatewayDecision('RespondActivityTaskCompleted', complete(handedToken), machine);
    expect('forward' in decided && Buffer.from(ws.RespondActivityTaskCompletedRequest.decode(decided.forward).taskToken)).toEqual(token);
    expect('forward' in decided && Buffer.from(ws.RespondActivityTaskCompletedRequest.decode(decided.forward).result!.payloads![0]!.data!).toString()).toBe('ok');

    expect(gatewayDecision('RespondActivityTaskCompleted', complete(token), machine)).toEqual({ refused: 'a machine answers only for the tasks it was handed' });
    expect(gatewayDecision('RecordActivityTaskHeartbeat', complete(handedToken), { ...machine, deviceId: 'd2' })).toEqual({ refused: 'a machine answers only for the tasks it was handed' });
    expect(gatewayDecision('RespondActivityTaskFailed', complete(handedToken), { ...machine, keys: ['another-key'] })).toMatchObject({ refused: anyOf(String) });
    expect(gatewayDecision('RespondActivityTaskCanceled', complete(handedToken), { ...machine, keys: ['another-key', 'the-key'] })).toMatchObject({ forward: anyOf(Buffer) });
  });

  it('reads which workflow a task it hands out belongs to, and none from an empty poll', () => {
    const answer = bytes(ws.PollActivityTaskQueueResponse.encode({ taskToken: Buffer.from('t'), workflowExecution: { workflowId: 'run-7', runId: 'r' }, activityId: '1' }));
    expect(handedWorkflowOf(answer)).toBe('run-7');
    expect(handedWorkflowOf(Buffer.alloc(0))).toBeUndefined();
    expect(handedWorkflowOf(bytes(ws.PollActivityTaskQueueResponse.encode({ workflowExecution: { workflowId: 'run-7' } })))).toBeUndefined();
  });

  it('leaves an empty poll, and every field it does not touch, exactly as Temporal sent it', () => {
    expect(sealedPollAnswer(Buffer.alloc(0), 'd1', 'k')).toEqual(Buffer.alloc(0));
    const unknown = Buffer.concat([bytes(ws.PollActivityTaskQueueResponse.encode({ taskToken: Buffer.from('t') })), Buffer.from([0xfa, 0x3e, 0x02, 0x68, 0x69])]);
    const sealed = sealedPollAnswer(unknown, 'd1', 'k');
    expect(sealed.subarray(sealed.length - 5)).toEqual(Buffer.from([0xfa, 0x3e, 0x02, 0x68, 0x69]));
    expect(wireFields(withBytesField(unknown, 1, Buffer.from('x'))).map((field) => field.number)).toEqual([1, 1007]);
  });

  it('reads and writes a gRPC frame, compressed or not', () => {
    const message = Buffer.from('hello');
    expect(unframe(frame(message), undefined)).toEqual(message);
    const zipped = zlib.gzipSync(message);
    const compressed = Buffer.concat([Buffer.from([1, 0, 0, 0, zipped.length]), zipped]);
    expect(unframe(compressed, 'gzip')).toEqual(message);
    expect(() => unframe(compressed, 'snappy')).toThrow(/snappy/);
  });

  it('refuses a compressed message that inflates past what Temporal takes, as too large', () => {
    const zipped = zlib.gzipSync(Buffer.alloc(TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES + 1));
    const head = Buffer.from([1, 0, 0, 0, 0]);
    head.writeUInt32BE(zipped.length, 1);
    expect(() => unframe(Buffer.concat([head, zipped]), 'gzip')).toThrow(MessageTooLarge);
    const fits = zlib.gzipSync(Buffer.alloc(TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES));
    head.writeUInt32BE(fits.length, 1);
    expect(unframe(Buffer.concat([head, fits]), 'gzip')).toHaveLength(TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES);
  });

  it('refuses an uncompressed message longer than Temporal takes, as too large', () => {
    expect(() => unframe(frame(Buffer.alloc(TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES + 1)), undefined)).toThrow(MessageTooLarge);
  });
});
