import { randomUUID } from 'node:crypto';
import type { AppHttp } from '../services/app-apis.js';

interface HeldUser { id: string; userName: string; name: string; email: string; isAdmin: boolean; password: string; epoch: number }
interface HeldPlayer { id: string; userId: string; name: string; apiKey: string }
interface Issued { userId: string; userName: string; epoch: number }

const TAKEN = { errors: { userName: 'ra.validation.unique' } };
const refused = (status: number, body: unknown = { error: 'refused' }): Response => Response.json(body, { status });

export function navidromeInMemory(): AppHttp {
  const users = new Map<string, HeldUser>();
  const players = new Map<string, HeldPlayer>();
  const tokens = new Map<string, Issued>();
  const named = (userName: string) => [...users.values()].find((user) => user.userName.toLowerCase() === userName.toLowerCase());
  const shown = ({ id, userName, name, email, isAdmin }: HeldUser) => ({ id, userName, name, email, isAdmin });
  const administers = ({ isAdmin }: HeldUser): boolean => isAdmin;
  const saved = (given: Partial<HeldUser>): HeldUser => {
    const user = { id: randomUUID(), userName: '', name: '', email: '', password: '', epoch: 0, isAdmin: false, ...given };
    users.set(user.id, user);
    return user;
  };
  const subsonicOf = (user: HeldUser): string => `md5-${user.id}-${user.epoch}`;
  const signedIn = (userName: string, password: string): Response => {
    const user = named(userName);
    if (!user || user.password !== password) return refused(401, { error: 'Invalid username or password' });
    const token = `token-${randomUUID()}`;
    tokens.set(token, { userId: user.id, userName: user.userName, epoch: user.epoch });
    return Response.json({ id: user.id, isAdmin: administers(user), name: user.name, username: user.userName, subsonicSalt: 'salt', subsonicToken: subsonicOf(user), token });
  };
  const callerOf = (init: RequestInit): HeldUser | undefined => {
    const issued = tokens.get((new Headers(init.headers).get('x-nd-authorization') ?? '').replace('Bearer ', ''));
    const user = issued && users.get(issued.userId);
    return user && user.epoch === issued.epoch && user.userName === issued.userName ? user : undefined;
  };
  const changed = (user: HeldUser, given: Partial<HeldUser>): Response => {
    const { password, ...rest } = given;
    const other = named(given.userName ?? user.userName);
    if (other && other.id !== user.id) return refused(400, TAKEN);
    Object.assign(user, rest, { id: user.id, epoch: password ? user.epoch + 1 : user.epoch, password: password || user.password });
    return Response.json({ id: user.id });
  };
  const usersAnswer = (method: string, id: string | undefined, given: Partial<HeldUser>): Response => {
    if (id === undefined) return method === 'POST' && named(given.userName ?? '') ? refused(400, TAKEN) : Response.json(method === 'POST' ? { id: saved(given).id } : [...users.values()].map(shown));
    const user = users.get(id);
    if (!user) return refused(404);
    if (method === 'PUT') return changed(user, given);
    if (method === 'DELETE') {
      users.delete(id);
      for (const player of players.values()) if (player.userId === id) players.delete(player.id);
      return Response.json({});
    }
    return Response.json(shown(user));
  };
  const playersAnswer = (method: string, id: string | undefined, caller: HeldUser, given: Partial<HeldPlayer>): Response => {
    if (method === 'POST') {
      const player = { id: randomUUID(), userId: caller.id, name: given.name ?? '', apiKey: given.apiKey ?? '' };
      players.set(player.id, player);
      return Response.json({ id: player.id });
    }
    if (method === 'PUT') {
      const player = players.get(id ?? '');
      if (!player) return refused(404);
      if (given.apiKey !== undefined) player.apiKey = given.apiKey;
      return Response.json({ id: player.id });
    }
    return Response.json([...players.values()].filter((player) => administers(caller) || player.userId === caller.id).map(({ apiKey, ...player }) => ({ ...player, hasApiKey: apiKey !== '' })));
  };
  return async (path, init = {}) => {
    const url = new URL(path, 'http://navidrome');
    const method = init.method ?? 'GET';
    const given = (init.body ? JSON.parse(init.body as string) : {}) as Record<string, string>;
    if (url.pathname === '/auth/createAdmin') {
      if (users.size > 0) return refused(403);
      saved({ userName: given.username!, name: given.username!, password: given.password!, isAdmin: true });
      return signedIn(given.username!, given.password!);
    }
    if (url.pathname === '/auth/login') return signedIn(given.username!, given.password!);
    if (url.pathname === '/rest/ping.view') {
      const asked = url.searchParams;
      const user = named(asked.get('u') ?? '');
      const known = asked.has('apiKey') ? [...players.values()].some((player) => player.apiKey !== '' && player.apiKey === asked.get('apiKey')) : user !== undefined && subsonicOf(user) === asked.get('t');
      return Response.json({ 'subsonic-response': { status: known ? 'ok' : 'failed' } });
    }
    const caller = callerOf(init);
    if (!caller) return refused(401);
    const [, , resource, id] = url.pathname.split('/');
    if (resource === 'player') return playersAnswer(method, id, caller, given);
    if (resource === 'album') return Response.json([]);
    if (resource === 'user') return administers(caller) ? usersAnswer(method, id, given) : refused(403);
    throw new Error(`this Navidrome does not answer ${method} ${path}`);
  };
}
