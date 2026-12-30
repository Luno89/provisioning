import { describe, expect, it } from 'vitest';
import { largestUsers, memoryNow, programFrom, type Program, type ProgramRead } from './memory.js';

const GB = 1024 ** 2;
const meminfo = (availableKb: number): string => `MemTotal:       65615872 kB\nMemFree:        12000000 kB\nMemAvailable:   ${availableKb} kB\nSwapTotal:      80567292 kB\nSwapFree:       53477376 kB\n`;
const KONSOLE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.kde.konsole-24045.scope/tab(2447281).scope\n';
const read = (args: string[], anonKb: number, cgroup = KONSOLE, shmemKb = 0): ProgramRead => ({ cmdline: `${args.join('\0')}\0`, status: `Name:\tnode-MainThread\nVmRSS:\t${anonKb + shmemKb + 5000} kB\nRssAnon:\t${anonKb} kB\nRssFile:\t5000 kB\nRssShmem:\t${shmemKb} kB\nVmSwap:\t99999 kB\n`, cgroup });
const vm = (memory: string[], holdsGB: number, name = ['-name', 'world-a-root']): ProgramRead => read(['/usr/bin/qemu-system-x86_64', ...name, '-enable-kvm', ...memory, '-smp', '4'], holdsGB * GB);
const program = (one: ProgramRead): Program => programFrom(one)!;

describe('the memory this computer has', () => {
  it('reads what is available and what there is in all, in MB, from /proc/meminfo, and counts no swap: 51 GB of it was free when the memory watchdog ended a soak and the terminal it ran in', () => {
    expect(memoryNow(meminfo(16467968), [])).toEqual({ totalMB: 64078, availableMB: 16082 });
  });

  it('fails when /proc/meminfo has no figure to read', () => {
    expect(() => memoryNow('MemTotal: 1024 kB\n', [])).toThrow('/proc/meminfo has no MemAvailable');
  });

  it('takes off what each running VM was given and has not taken yet, since the VM will take it', () => {
    expect(memoryNow(meminfo(40 * GB), [program(vm(['-m', '12288'], 2)), program(vm(['-m', '20480'], 21)), program(read(['node', 'x.js'], 3 * GB))]).availableMB).toBe(30 * 1024);
  });

  it('has none left, never less, where the VMs running were given more than there is', () => {
    expect(memoryNow(meminfo(4 * GB), [program(vm(['-m', '12288'], 1))]).availableMB).toBe(0);
  });
});

describe('what a program on this computer holds', () => {
  it('is its own memory and what it shares, never the files it maps, which the kernel takes back', () => {
    expect(program(read(['/usr/bin/node', 'x.js'], 2 * GB, KONSOLE, GB)).holdsMB).toBe(3072);
  });

  it('is read for a VM with what it was given, however QEMU was told it, and QEMU\'s own 128 MB when it was told nothing', () => {
    const given = (...memory: string[]) => program(vm(memory, 0)).givenMB;
    expect([given('-m', '12288'), given('-m', '4G'), given('-m', 'size=4194304k'), given('-m', 'size=2048M,slots=2,maxmem=8G'), given()]).toEqual([12288, 4096, 4096, 2048, 128]);
    expect(() => given('-m', 'plenty')).toThrow('the VM world-a-root was given memory as "plenty", which cannot be read');
  });

  it('is not asked of a kernel thread, which has no memory of its own', () => {
    expect(programFrom({ cmdline: '', status: 'Name:\tkthreadd\n', cgroup: '0::/\n' })).toBeUndefined();
  });
});

describe('the largest users of memory', () => {
  const container = `0::/system.slice/docker-70ecf80d0fcf${'a'.repeat(52)}.scope/kubelet/kubepods/pod1\n`;
  const pod = '0::/kubepods.slice/kubepods-burstable.slice/cri-containerd-fd96c617.scope\n';

  it('are named by what a person can stop, largest first: a VM with all it was given, the cluster with its pods, a container, and the programs of one unit together', () => {
    const programs = [
      vm(['-m', '12288'], 2), vm(['-m', '6144'], 6, ['-name', 'guest=other,debug-threads=on']), vm(['-m', '1024'], 1, []),
      read(['/usr/local/bin/k3s server'], GB, '0::/system.slice/k3s.service\n'), read(['postgres: checkpointer'], 4 * GB, pod),
      read(['/k3s', 'server'], 4 * GB, container),
      read(['/usr/bin/node', 'a.js'], 4 * GB), read(['node', 'b.js'], 3 * GB), read(['claude'], 2 * GB),
      read(['loose'], 0.5 * GB, '0::/\n'),
    ].map(program);
    expect(largestUsers(programs)).toBe([
      'the VM world-a-root (12.0 GB)', 'node in app-org.kde.konsole-24045.scope (7.0 GB)', 'the VM other (6.0 GB)', 'this computer\'s cluster (5.0 GB)',
      'Docker\'s container 70ecf80d0fcf (4.0 GB)', 'claude in app-org.kde.konsole-24045.scope (2.0 GB)', 'a VM with no name (1.0 GB)', 'loose (512.0 MB)',
    ].join(', '));
  });

  it('are the eight largest', () => {
    const programs = Array.from({ length: 12 }, (_, at) => program(read([`p${at}`], (at + 1) * GB)));
    expect(largestUsers(programs).split(', ')).toHaveLength(8);
    expect(largestUsers(programs)).toMatch(/^p11 in /);
  });
});
