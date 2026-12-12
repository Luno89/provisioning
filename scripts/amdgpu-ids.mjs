import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = 'packages/engine-core/src/amdgpu-ids.ts';
const IN_IMAGE = '/usr/share/libdrm/amdgpu.ids';

const pins = JSON.parse(readFileSync(`${ROOT}dependencies.pins.json`, 'utf8'));
const pinOf = (name) => {
  const pin = pins.components.find((component) => component.name === name);
  if (!pin) throw new Error(`the pins file names no ${name}`);
  return pin;
};
const plugin = pinOf('amd-device-plugin');
const table = pinOf('amd-device-plugin-amdgpu-ids');
if (table.version !== plugin.version) throw new Error(`the pinned amdgpu.ids is of the AMD device plugin ${table.version}, and the plugin pinned is ${plugin.version}`);

const image = `${plugin.source.replace(/^docker\.io\//, '').replace(/:[^:/]+$/, '')}@sha256:${plugin.sha256}`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
docker('pull', '-q', image);
const container = docker('create', image);
let archive;
try {
  archive = execFileSync('docker', ['cp', `${container}:${IN_IMAGE}`, '-']);
} finally {
  docker('rm', container);
}
const text = execFileSync('tar', ['-xO'], { input: archive, encoding: 'utf8' });
const sha256 = createHash('sha256').update(text).digest('hex');
if (sha256 !== table.sha256) throw new Error(`${IN_IMAGE} in ${image} has sha256 ${sha256}, and the pins file says ${table.sha256}`);
if (/[`\\]|\$\{/.test(text)) throw new Error(`${IN_IMAGE} holds a character a template literal would change`);

writeFileSync(`${ROOT}${OUT}`, `export const AMDGPU_IDS_OF = 'rocm/k8s-device-plugin:${table.version}';\n\nexport const AMDGPU_IDS_SHA256 = '${sha256}';\n\nexport const AMDGPU_IDS = \`${text}\`;\n`);
console.log(`written: ${OUT}, ${IN_IMAGE} of ${image}`);
