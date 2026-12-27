import { readFileSync } from 'node:fs';

export interface Memory { totalMB: number; availableMB: number }

function said(meminfo: string, name: string): number {
  const kb = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(meminfo)?.[1];
  if (!kb) throw new Error(`/proc/meminfo has no ${name}`);
  return Math.floor(Number(kb) / 1024);
}

export const memoryNow = (meminfo: string = readFileSync('/proc/meminfo', 'utf8')): Memory => ({ availableMB: said(meminfo, 'MemAvailable'), totalMB: said(meminfo, 'MemTotal') });
