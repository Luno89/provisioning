import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { TEMPORAL_SETUP_QUERY } from '@koala/engine-core/temporal-setup';
import { encodeVarint, wireFields } from './protobuf-wire.js';

export const WORKFLOW_SERVICE = '/temporal.api.workflowservice.v1.WorkflowService/';

export const TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES = 4 * 1024 * 1024;

const OPERATOR_SERVICE ='/temporal.api.operatorservice.v1.OperatorService/';

export type GatewayCall =
  | 'GetSystemInfo'
  | 'DescribeNamespace'
  | 'ListSearchAttributes'
  | 'ListWorkflowExecutions'
  | 'PollActivityTaskQueue'
  | 'RecordActivityTaskHeartbeat'
  | 'RespondActivityTaskCompleted'
  | 'RespondActivityTaskFailed'
  | 'RespondActivityTaskCanceled'
  | 'ShutdownWorker';

export const GATEWAY_CALLS: readonly GatewayCall[] = [
  'GetSystemInfo', 'DescribeNamespace', 'ListWorkflowExecutions', 'PollActivityTaskQueue', 'RecordActivityTaskHeartbeat',
  'RespondActivityTaskCompleted', 'RespondActivityTaskFailed', 'RespondActivityTaskCanceled', 'ShutdownWorker',
];

const OPERATOR_CALLS: readonly GatewayCall[] = ['ListSearchAttributes'];

const ON_A_TASK: ReadonlySet<GatewayCall> = new Set(['RecordActivityTaskHeartbeat', 'RespondActivityTaskCompleted', 'RespondActivityTaskFailed', 'RespondActivityTaskCanceled']);

const NAMESPACE_FIELD: Record<GatewayCall, number | undefined> = {
  GetSystemInfo: undefined,
  DescribeNamespace: 1,
  ListSearchAttributes: 1,
  ListWorkflowExecutions: 1,
  PollActivityTaskQueue: 1,
  ShutdownWorker: 1,
  RecordActivityTaskHeartbeat: 4,
  RespondActivityTaskCompleted: 4,
  RespondActivityTaskFailed: 4,
  RespondActivityTaskCanceled: 4,
};

const TASK_TOKEN_FIELD = 1;
const TASK_QUEUE_FIELD = 2;
const TASK_QUEUE_NAME_FIELD = 1;
const WORKFLOW_EXECUTION_FIELD = 4;
const WORKFLOW_ID_FIELD = 1;
const LIST_QUERY_FIELD = 4;

export const deviceQueueOf = (deviceId: string): string => `device-${deviceId}`;

const callIn = (path: string, service: string, calls: readonly GatewayCall[]): GatewayCall | undefined => {
  if (!path.startsWith(service)) return undefined;
  const name = path.slice(service.length);
  return (calls as readonly string[]).includes(name) ? name as GatewayCall : undefined;
};

export function gatewayCallOf(path: string): GatewayCall | undefined {
  return callIn(path, WORKFLOW_SERVICE, GATEWAY_CALLS) ?? callIn(path, OPERATOR_SERVICE, OPERATOR_CALLS);
}

const bytesFields = (message: Buffer, number: number): Buffer[] =>
  wireFields(message).filter((field) => field.number === number && field.value !== undefined).map((field) => field.value!);

const singleBytesField = (message: Buffer, number: number): { value?: Buffer; duplicate?: true } => {
  const found = bytesFields(message, number);
  if (found.length > 1) return { duplicate: true };
  return found[0] ? { value: found[0] } : {};
};

const bytesField = (message: Buffer, number: number): Buffer | undefined => wireFields(message).find((field) => field.number === number && field.value)?.value;

export function withBytesField(message: Buffer, number: number, value: Buffer): Buffer {
  const parts = wireFields(message).map((field) => (field.number === number && field.value
    ? Buffer.concat([encodeVarint(number * 8 + 2), encodeVarint(value.length), value])
    : message.subarray(field.start, field.end)));
  return Buffer.concat(parts);
}

export const GRPC_FRAME_HEAD_BYTES = 5;

export class MessageTooLarge extends Error {
  constructor() {
    super(`a message between a machine and Temporal is larger than the ${TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES} bytes Temporal takes`);
  }
}

const inflated = (message: Buffer): Buffer => {
  try {
    return zlib.gunzipSync(message, { maxOutputLength: TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new MessageTooLarge();
    throw err;
  }
};

export function unframe(body: Buffer, encoding: string | undefined): Buffer {
  if (body.length < GRPC_FRAME_HEAD_BYTES) throw new Error('a gRPC message was shorter than its frame');
  const length = body.readUInt32BE(1);
  if (length > TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES) throw new MessageTooLarge();
  const message = body.subarray(GRPC_FRAME_HEAD_BYTES, GRPC_FRAME_HEAD_BYTES + length);
  if (body[0] === 0) return message;
  if (encoding === 'gzip') return inflated(message);
  throw new Error(`a gRPC message compressed as ${encoding ?? 'nothing named'} cannot be read here`);
}

export function frame(message: Buffer): Buffer {
  const head = Buffer.alloc(GRPC_FRAME_HEAD_BYTES);
  head.writeUInt32BE(message.length, 1);
  return Buffer.concat([head, message]);
}

export interface GatewayRequest {
  namespace?: string | undefined;
  taskQueue?: string | undefined;
  taskToken?: Buffer | undefined;
  ambiguous?: string | undefined;
}

export function gatewayRequestOf(call: GatewayCall, message: Buffer): GatewayRequest {
  const namespaceField = NAMESPACE_FIELD[call];
  const namespaceFound = namespaceField === undefined ? undefined : singleBytesField(message, namespaceField);
  if (namespaceFound?.duplicate) return { ambiguous: 'namespace' };
  const namespace = namespaceFound?.value?.toString('utf8');
  const queueFound = call === 'PollActivityTaskQueue' ? singleBytesField(message, TASK_QUEUE_FIELD) : undefined;
  if (queueFound?.duplicate) return { ambiguous: 'task_queue' };
  const queueNameFound = queueFound?.value ? singleBytesField(queueFound.value, TASK_QUEUE_NAME_FIELD) : undefined;
  if (queueNameFound?.duplicate) return { ambiguous: 'task_queue.name' };
  const tokenFound = ON_A_TASK.has(call) ? singleBytesField(message, TASK_TOKEN_FIELD) : undefined;
  if (tokenFound?.duplicate) return { ambiguous: 'task_token' };
  return {
    ...(namespace !== undefined ? { namespace } : {}),
    ...(queueFound?.value ? { taskQueue: queueNameFound?.value?.toString('utf8') ?? '' } : {}),
    ...(tokenFound?.value ? { taskToken: tokenFound.value } : {}),
  };
}

const SEAL = Buffer.from('KGW1');
const MAC_LENGTH = 32;

const macOf = (key: string, deviceId: string, token: Buffer): Buffer =>
  crypto.createHmac('sha256', key).update(`machine-task:${deviceId}:`).update(token).digest();

export const sealToken = (token: Buffer, deviceId: string, key: string): Buffer => Buffer.concat([token, macOf(key, deviceId, token), SEAL]);

export function unsealToken(sealed: Buffer, deviceId: string, keys: readonly string[]): Buffer | undefined {
  if (sealed.length <= MAC_LENGTH + SEAL.length || !sealed.subarray(sealed.length - SEAL.length).equals(SEAL)) return undefined;
  const token = sealed.subarray(0, sealed.length - MAC_LENGTH - SEAL.length);
  const mac = sealed.subarray(sealed.length - MAC_LENGTH - SEAL.length, sealed.length - SEAL.length);
  return keys.some((key) => crypto.timingSafeEqual(mac, macOf(key, deviceId, token))) ? token : undefined;
}

export function handedWorkflowOf(answer: Buffer): string | undefined {
  const token = bytesField(answer, TASK_TOKEN_FIELD);
  if (!token || token.length === 0) return undefined;
  const execution = bytesField(answer, WORKFLOW_EXECUTION_FIELD);
  const workflowId = execution ? bytesField(execution, WORKFLOW_ID_FIELD)?.toString('utf8') : undefined;
  return workflowId || undefined;
}

export const sealedPollAnswer = (message: Buffer, deviceId: string, key: string): Buffer => {
  const token = bytesField(message, TASK_TOKEN_FIELD);
  return token && token.length > 0 ? withBytesField(message, TASK_TOKEN_FIELD, sealToken(token, deviceId, key)) : message;
};

export type GatewayDecision = { forward: Buffer } | { refused: string };

export function gatewayDecision(
  call: GatewayCall,
  message: Buffer,
  machine: { deviceId: string; namespace: string; keys: readonly string[] },
): GatewayDecision {
  const request = gatewayRequestOf(call, message);
  if (request.ambiguous) return { refused: `a machine request may name ${request.ambiguous} only once` };
  if (call !== 'GetSystemInfo' && request.namespace !== machine.namespace) return { refused: `a machine works only in the namespace ${machine.namespace}` };
  if (call === 'PollActivityTaskQueue' && request.taskQueue !== deviceQueueOf(machine.deviceId)) {
    return { refused: `a machine takes work only from its own queue, ${deviceQueueOf(machine.deviceId)}` };
  }
  if (call === 'ListWorkflowExecutions') {
    const query = singleBytesField(message, LIST_QUERY_FIELD);
    if (query.duplicate) return { refused: 'a machine request may name query only once' };
    if (query.value?.toString('utf8') !== TEMPORAL_SETUP_QUERY) {
      return { refused: 'a machine asks Temporal only for its own work: it lists no workflows, only whether Temporal is set up for Koala' };
    }
  }
  if (!ON_A_TASK.has(call)) return { forward: message };
  const token = request.taskToken ? unsealToken(request.taskToken, machine.deviceId, machine.keys) : undefined;
  if (!token) return { refused: 'a machine answers only for the tasks it was handed' };
  return { forward: withBytesField(message, TASK_TOKEN_FIELD, token) };
}
