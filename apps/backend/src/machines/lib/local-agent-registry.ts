import type { Socket } from 'socket.io';

interface DeviceConnection {
  socket: Socket;
  ownerId: string;
  rootDir: string;
  connectedAt: number;
}

const devices = new Map<string, DeviceConnection>();

export function registerDevice(
  deviceId: string,
  ownerId: string,
  rootDir: string,
  socket: Socket,
): void {
  devices.set(deviceId, { socket, ownerId, rootDir, connectedAt: Date.now() });
}

export function unregisterDevice(deviceId: string, socket: Socket): void {
  if (devices.get(deviceId)?.socket === socket) devices.delete(deviceId);
}

export function localAgentStatus(deviceId: string): { online: boolean; connectedAt?: string } {
  const conn = devices.get(deviceId);
  return conn
    ? { online: true, connectedAt: new Date(conn.connectedAt).toISOString() }
    : { online: false };
}

export class DeviceGoneError extends Error {
  constructor(deviceId: string) {
    super(`Local device ${deviceId} disconnected before it answered`);
    this.name = 'DeviceGoneError';
  }
}

function ask<T>(deviceId: string, conn: DeviceConnection, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!conn.socket.connected) return reject(new DeviceGoneError(deviceId));
    const gone = () => reject(new DeviceGoneError(deviceId));
    conn.socket.once('disconnect', gone);
    conn.socket.emit(event, payload, (response: T) => {
      conn.socket.off('disconnect', gone);
      resolve(response);
    });
  });
}

function connectionFor(deviceId: string, ownerId: string): DeviceConnection {
  const conn = devices.get(deviceId);
  if (!conn) throw new Error(`Local device ${deviceId} is not connected`);
  if (conn.ownerId !== ownerId) throw new Error(`Local device ${deviceId} does not belong to this account`);
  return conn;
}

export function askDevice<T>(deviceId: string, ownerId: string, event: string, payload: unknown): Promise<T> {
  return ask<T>(deviceId, connectionFor(deviceId, ownerId), event, payload);
}

export function dropDevice(deviceId: string): void {
  const connection = devices.get(deviceId);
  if (!connection) return;
  connection.socket.disconnect(true);
  devices.delete(deviceId);
}

export function tellDevice(deviceId: string, event: string): boolean {
  const conn = devices.get(deviceId);
  if (!conn?.socket.connected) return false;
  conn.socket.emit(event, {});
  return true;
}

export interface LocalExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export async function execOnDevice(
  deviceId: string,
  ownerId: string,
  leafId: string,
  command: string,
  timeoutMs?: number,
  cwd?: string,
  workspace?: string,
): Promise<LocalExecResult> {
  const conn = connectionFor(deviceId, ownerId);
  return ask<LocalExecResult>(deviceId, conn, 'sandbox:exec', { leafId, command, ...(cwd ? { cwd } : {}), ...(workspace ? { workspace } : {}), ...(timeoutMs ? { timeoutMs } : {}) })
    .catch((err: Error) => ({ stdout: '', stderr: err.message, exitCode: -1, timedOut: false }));
}

const answered = <T>(response: T | { error: string }): T => {
  if (response && typeof response === 'object' && 'error' in response) throw new Error((response as { error: string }).error);
  return response as T;
};

export async function readFileOnDevice(deviceId: string, ownerId: string, leafId: string, path: string): Promise<string> {
  const conn = connectionFor(deviceId, ownerId);
  return answered(await ask<{ content: string } | { error: string }>(deviceId, conn, 'sandbox:readFile', { leafId, path })).content;
}

export async function writeFileOnDevice(deviceId: string, ownerId: string, leafId: string, path: string, content: string | Buffer): Promise<void> {
  const conn = connectionFor(deviceId, ownerId);
  const sent = typeof content === 'string' ? { content } : { content: content.toString('base64'), encoding: 'base64' as const };
  answered(await ask<Record<string, never> | { error: string } | undefined>(deviceId, conn, 'sandbox:writeFile', { leafId, path, ...sent }) ?? {});
}

export interface LocalDirEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
}

export async function listDirOnDevice(deviceId: string, ownerId: string, dirPath: string): Promise<LocalDirEntry[]> {
  const conn = connectionFor(deviceId, ownerId);
  return answered(await ask<{ entries: LocalDirEntry[] } | { error: string }>(deviceId, conn, 'sandbox:listDir', { path: dirPath })).entries;
}

export async function deleteFileOnDevice(deviceId: string, ownerId: string, filePath: string): Promise<void> {
  const conn = connectionFor(deviceId, ownerId);
  answered(await ask<Record<string, never> | { error: string } | undefined>(deviceId, conn, 'sandbox:deleteFile', { path: filePath }) ?? {});
}
