import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ciToolLine, ciTools } from '../../scripts/pin.mjs';
import { pinsWritten } from '../../scripts/pins-write.mjs';

interface Use { file: string; pattern: string; arch?: string }
interface Component {
  kind: string;
  name: string;
  version: string;
  sha256?: string;
  sha512?: string;
  sha256s?: Record<string, string>;
  ciTool?: boolean;
  github?: string;
  released?: string;
  uses?: Use[];
  shaUses?: Use[];
  sourceUses?: Use[];
  toolParsers?: string[];
  toolParsersUses?: Use[];
}
interface Pins { components: Component[]; unpinned: { name: string; how: string; usedIn: string[] }[] }

const root = new URL('../../', import.meta.url);
const read = (file: string): string => readFileSync(new URL(file, root), 'utf8');
const pins = JSON.parse(read('dependencies.pins.json')) as Pins;

const found = (use: Use): string[] => [...read(use.file).matchAll(new RegExp(use.pattern, 'gm'))].map((match) => match[1]!);

describe('the pins file', () => {
  it('names every component with a kind, a version and, where it has one, a well-formed checksum', () => {
    for (const component of pins.components) {
      expect(['binary', 'image', 'chart', 'action', 'npm', 'go', 'pypi', 'data'], component.name).toContain(component.kind);
      expect(component.version, component.name).toMatch(/\S/);
      if (component.sha256) expect(component.sha256, component.name).toMatch(/^[0-9a-f]{64}$/);
      if (component.sha512) expect(component.sha512, component.name).toMatch(/^[0-9a-f]{128}$/);
      for (const [arch, sha] of Object.entries(component.sha256s ?? {})) expect(sha, `${component.name} ${arch}`).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('is what every file that names a component says, so a version changed in one place alone fails here', () => {
    for (const component of pins.components) {
      for (const use of component.uses ?? []) {
        const versions = found(use);
        expect(versions.length, `${component.name} in ${use.file}`).toBeGreaterThan(0);
        expect(new Set(versions), `${component.name} in ${use.file}`).toEqual(new Set([component.version]));
      }
      for (const use of component.shaUses ?? []) {
        const wanted = use.arch ? component.sha256s?.[use.arch] : component.sha256 ?? component.sha512;
        expect(wanted, `${component.name}'s ${use.arch ?? ''} checksum in the pins file`).toBeDefined();
        expect(new Set(found(use)), `${component.name}'s ${use.arch ?? ''} checksum in ${use.file}`).toEqual(new Set([wanted]));
      }
    }
  });

  it('is what every file says, sources included, so npm run pins:write would change nothing', () => {
    expect([...pinsWritten(pins, read).keys()]).toEqual([]);
  });

  it('hands ci-tools.sh each tool, which holds no version or checksum of its own', () => {
    const script = read('scripts/ci-tools.sh');
    expect(script).not.toMatch(/[0-9a-f]{64}/);
    expect(script).not.toMatch(/releases\/download\/v[0-9]/);
    for (const tool of ciTools(pins) as Component[]) {
      expect(ciToolLine(pins, tool.name)).toMatch(new RegExp(`^${tool.version.replace(/\./g, '\\.')}\\|${tool.sha256}\\|https://`));
    }
    expect(ciToolLine(pins, 'nothing-by-that-name')).toBeUndefined();
  });

  it('records when each component from GitHub or a chart repository was released, so nothing asks at runtime', () => {
    const dated = pins.components.filter((component) => component.github || component.kind === 'chart');
    expect(dated.length).toBeGreaterThan(0);
    for (const component of dated) {
      expect(component.released, `${component.name}@${component.version}`).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }
  });

  it('tests against the k3s that machines run', () => {
    const binary = pins.components.find((component) => component.kind === 'binary' && component.name === 'k3s');
    const image = pins.components.find((component) => component.name === 'k3s-test-image');
    expect(image?.version.replace('-k3s', '+k3s')).toBe(binary?.version);
  });

  it('installs exactly one MongoDB driver, the one the pins file names, so every workspace and connect-mongo talk to Mongo through the same code', () => {
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
    const installed = Object.entries(lock.packages)
      .filter(([path]) => path === 'node_modules/mongodb' || path.endsWith('/node_modules/mongodb'))
      .map(([path, entry]) => `${path}@${entry.version}`);
    const pinned = pins.components.find((component) => component.kind === 'npm' && component.name === 'mongodb');
    expect(installed).toEqual([`node_modules/mongodb@${pinned?.version}`]);
  });

  it('runs Odoo and Odoo projects only on images pinned by digest, Odoo\'s own named once, for its construct and its sign-in', () => {
    const imageRefs = (file: string): string[] => [...read(file).matchAll(/\b(?:docker\.io\/)?(?:library\/)?(?:odoo|postgres):[0-9{][^\s"'`)]*/g)].map((match) => match[0]);
    const odooFiles = ['packages/cdktf-infra/constructs/odoo-native.ts', 'packages/cdktf-infra/lib/odoo-database.ts','apps/backend/src/releases/lib/odoo-chart-template.ts', 'apps/backend/src/projects/lib/project-templates.ts'];
    for (const file of odooFiles) {
      const refs = imageRefs(file);
      expect(refs.length, file).toBeGreaterThan(0);
      for (const ref of refs) expect(ref, file).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
    expect(read('apps/backend/src/infrastructure/lib/app-spec.ts')).not.toMatch(/library\/odoo|bitnamilegacy\/odoo/);
    expect(read('apps/backend/src/activities/DeployAppActivity.ts')).not.toMatch(/odoo: \{ repo:/);
    expect(read('apps/frontend/src/features/infrastructure/lib/wizard-defaults.ts')).not.toMatch(/library\/odoo/);
    expect(pins.unpinned.map((entry) => entry.name)).not.toContain('library/odoo');
  });

  it('builds Koala\'s Odoo image with Python packages only from the pins file, pip refusing any whose hash is not the pinned one', () => {
    const requirements = read('docker/odoo/requirements.txt').split('\n').filter((line) => line.trim() !== '');
    const pypi = pins.components.filter((component) => component.kind === 'pypi');
    expect(pypi.map((component) => component.name)).toContain('PyJWT');
    expect(requirements).toEqual(pypi.map((component) => `${component.name}==${component.version} --hash=sha256:${component.sha256}`));
    expect(read('docker/odoo/Dockerfile')).toMatch(/pip install --require-hashes --no-deps [^\n]*-r [^\n]*requirements\.txt/);
  });

  it('lists what is still installed without a pin, each with where', () => {
    const readable = (file: string): boolean => { try { read(file); return true; } catch { return false; } };
    expect(pins.unpinned.filter((entry) => entry.usedIn.length === 0 || !entry.usedIn.every(readable)).map((entry) => entry.name)).toEqual([]);
  });

  it('records the supported tool parsers with every pinned model server image, kept in sync by pins:write', () => {
    for (const name of ['vllm/vllm-openai', 'vllm/vllm-openai-rocm', 'theroyallab/tabbyapi', 'stilldeadcode/radiance']) {
      const component = pins.components.find((entry) => entry.kind === 'image' && entry.name === name);
      expect(component?.toolParsers, name).toBeDefined();
      expect(Array.isArray(component?.toolParsers), name).toBe(true);
      expect((component?.toolParsersUses ?? []).length, name).toBeGreaterThan(0);
    }
    const radiance = pins.components.find((entry) => entry.kind === 'image' && entry.name === 'stilldeadcode/radiance');
    expect(radiance?.toolParsers).toEqual([]);
  });
});
