import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UNREACHABLE_MINUTES, graceLeftMs, hearAlso, instanceReachMail, isDown, nextReach, peopleNamed, presenceAuth, reachAtStart, rootReachPush, tellsOwner, unreachableAfterMs, watched,
} from './instance-watch.js';
import type { InstanceRecord } from './instances.js';

describe('what an instance hears from root', () => {
  it('runs every handler given for one event, in the order they were given', () => {
    const heard: Record<string, () => void> = {};
    const ran: string[] = [];
    hearAlso(heard, 'connect', () => ran.push('machines'));
    hearAlso(heard, 'connect', () => ran.push('owner removal'));
    hearAlso(heard, 'owner:removing', () => ran.push('told'));
    heard.connect!();
    expect(ran).toEqual(['machines', 'owner removal']);
  });

  it('hands every handler what root said with the event', () => {
    const heard: Record<string, (said?: unknown) => void> = {};
    const ran: unknown[] = [];
    hearAlso(heard, 'project-people:changed', (said) => ran.push(said));
    hearAlso(heard, 'project-people:changed', (said) => ran.push(said));
    heard['project-people:changed']!({ people: ['bo'] });
    expect(ran).toEqual([{ people: ['bo'] }, { people: ['bo'] }]);
  });

  it('reads the people root named as changed, and nothing it cannot read as people', () => {
    expect(peopleNamed({ people: ['bo', 'cy'] })).toEqual(['bo', 'cy']);
    expect(peopleNamed({ people: [] })).toEqual([]);
    expect(peopleNamed({ people: ['bo', 7] })).toBeUndefined();
    expect(peopleNamed({ people: [''] })).toBeUndefined();
    expect(peopleNamed({})).toBeUndefined();
    expect(peopleNamed(undefined)).toBeUndefined();
    expect(peopleNamed('bo')).toBeUndefined();
  });
});

const TEN = 10 * 60_000;
const at = (minutes: number) => new Date(Date.parse('2026-10-29T10:00:00Z') + minutes * 60_000);

describe('one instance watched over time', () => {
  it('stays quiet until it has not answered for the whole threshold, then tells once', () => {
    let step = nextReach(undefined, true, at(0), TEN);
    expect(step).toEqual({ reach: { reachable: true, lastSeenAt: at(0).toISOString() } });
    step = nextReach(step.reach, false, at(1), TEN);
    expect(step.tell).toBeUndefined();
    expect(step.reach).toEqual({ reachable: false, lastSeenAt: at(0).toISOString(), unreachableSince: at(1).toISOString() });
    step = nextReach(step.reach, false, at(10), TEN);
    expect(step.tell).toBeUndefined();
    step = nextReach(step.reach, false, at(11), TEN);
    expect(step.tell).toBe('down');
    expect(isDown(step.reach)).toBe(true);
    step = nextReach(step.reach, false, at(30), TEN);
    expect(step.tell).toBeUndefined();
    expect(step.reach.unreachableSince).toBe(at(1).toISOString());
  });

  it('says once that it is back, and only after it was told down', () => {
    const down = nextReach(nextReach(undefined, false, at(0), TEN).reach, false, at(10), TEN);
    expect(down.tell).toBe('down');
    const back = nextReach(down.reach, true, at(12), TEN);
    expect(back.tell).toBe('back');
    expect(back.reach).toEqual({ reachable: true, lastSeenAt: at(12).toISOString() });
    expect(nextReach(back.reach, true, at(13), TEN).tell).toBeUndefined();
    const blip = nextReach(nextReach(back.reach, false, at(14), TEN).reach, true, at(15), TEN);
    expect(blip.tell).toBeUndefined();
  });

  it('counts the grace left from when it went, and none once told or present', () => {
    const gone = nextReach({ reachable: true, lastSeenAt: at(0).toISOString() }, false, at(1), TEN).reach;
    expect(graceLeftMs(gone, at(4), TEN)).toBe(7 * 60_000);
    expect(graceLeftMs(gone, at(20), TEN)).toBe(0);
    expect(graceLeftMs({ reachable: true }, at(4), TEN)).toBeUndefined();
    expect(graceLeftMs({ ...gone, toldDown: true }, at(20), TEN)).toBeUndefined();
    expect(graceLeftMs(undefined, at(4), TEN)).toBeUndefined();
  });

  it('gives every instance the whole grace again when root starts, keeping one already told down', () => {
    const stale = { reachable: false, lastSeenAt: at(0).toISOString(), unreachableSince: at(1).toISOString() };
    expect(reachAtStart(stale, at(60))).toEqual({ reachable: false, lastSeenAt: at(0).toISOString(), unreachableSince: at(60).toISOString() });
    expect(reachAtStart({ reachable: true, lastSeenAt: at(0).toISOString() }, at(60)).unreachableSince).toBe(at(60).toISOString());
    const told = { ...stale, toldDown: true };
    expect(reachAtStart(told, at(60))).toBe(told);
    expect(reachAtStart(undefined, at(60))).toEqual({ reachable: false, unreachableSince: at(60).toISOString() });
  });

  it('is ten minutes, which a live suite shortens with WATCH_UNREACHABLE_MINUTES, and refuses a threshold that is no number of minutes', () => {
    expect(unreachableAfterMs({})).toBe(DEFAULT_UNREACHABLE_MINUTES * 60_000);
    expect(unreachableAfterMs({})).toBe(TEN);
    expect(unreachableAfterMs({ WATCH_UNREACHABLE_MINUTES: '2' })).toBe(120_000);
    expect(() => unreachableAfterMs({ WATCH_UNREACHABLE_MINUTES: 'soon' })).toThrow('not a number of minutes: soon');
    expect(() => unreachableAfterMs({ WATCH_UNREACHABLE_MINUTES: '0' })).toThrow('not a number of minutes: 0');
  });
});

describe('which instances root watches and whom it tells', () => {
  const base: InstanceRecord = { id: 'inst-a', ownerId: 'o', url: 'https://a.example', createdAt: '', updatedAt: '', status: 'ready', meshIp: '100.64.0.9', name: 'a' };

  it('watches an instance in service that has connected, mesh or not, never a waiting one', () => {
    const present = { presence: true };
    expect(watched(base, present)).toBe(true);
    expect(watched({ ...base, meshIp: undefined }, present)).toBe(true);
    expect(watched(base, undefined)).toBe(false);
    expect(watched(base, { presence: false })).toBe(false);
    expect(watched({ ...base, status: 'waiting' }, present)).toBe(false);
  });

  it('takes an instance id and a token from a connection, nothing else', () => {
    expect(presenceAuth({ instanceId: 'inst-a', token: 't' })).toEqual({ instanceId: 'inst-a', token: 't' });
    expect(presenceAuth({ instanceId: 'inst-a', token: '' })).toBeUndefined();
    expect(presenceAuth({ instanceId: 3, token: 't' })).toBeUndefined();
    expect(presenceAuth(undefined)).toBeUndefined();
    expect(presenceAuth('inst-a')).toBeUndefined();
  });

  it('tells an own machine\'s owner unless switched off', () => {
    expect(tellsOwner(undefined)).toBe(true);
    expect(tellsOwner({ notifyWhenUnreachable: true })).toBe(true);
    expect(tellsOwner({ notifyWhenUnreachable: false })).toBe(false);
  });

  it('writes the email from what root saw, never anything the person typed', () => {
    const down = instanceReachMail('down', base, { reachable: false, unreachableSince: at(0).toISOString(), lastSeenAt: at(-1).toISOString(), toldDown: true }, at(12));
    expect(down.subject).toBe('Your instance a (inst-a) has not answered for 12 minutes');
    expect(down.text).toMatch(/own machine: that machine may be off, asleep or offline/);
    expect(down.text).toMatch(/Settings → Notifications/);
    expect(instanceReachMail('back', base, { reachable: true }, at(13)).subject).toBe('Your instance a (inst-a) answers again');
    expect(rootReachPush('down', 'https://app.example', { reachable: false, unreachableSince: at(0).toISOString() }, at(11)).body).toMatch(/for 11 minutes/);
    expect(rootReachPush('back', 'https://app.example', { reachable: true }, at(12)).title).toBe('Koala\'s root answers again');
  });
});
