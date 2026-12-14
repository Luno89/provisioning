import { describe, expect, it } from 'vitest';
import { codeRuns, npmRuns, shellRuns } from './script-runs.js';

describe('whether a shell file runs a script, by the lines that execute it', () => {
  it('does not take a script named in a message, an echoed command or a comment as run', () => {
    expect(shellRuns('    || die "the running kernel has no modules: run dnf upgrade, reboot, and run bootstrap.sh again"\n', 'bootstrap.sh')).toBe(false);
    expect(shellRuns('  echo "  1. systemctl start nowrinkles && bash scripts/root-node/root-ready.sh wait"\n', 'root-ready.sh')).toBe(false);
    expect(shellRuns('# bash scripts/root-node/root-ready.sh wait\nwarn "update it with update.sh"\n', 'root-ready.sh')).toBe(false);
    expect(shellRuns('  for piece in harden-host.sh units.sh; do\n    git cat-file -e "${REF}:scripts/root-node/${piece}" || die "no ${piece}"\n  done\n', 'units.sh')).toBe(false);
  });

  it('takes a script as run by bash, sh, source or a dot, after settings given before it', () => {
    expect(shellRuns('  bash "${HERE}/packages.sh" || die "root\'s packages did not install"\n', 'packages.sh')).toBe(true);
    expect(shellRuns('  REPO_DIR="$REPO_DIR" bash scripts/root-node/units.sh\n', 'units.sh')).toBe(true);
    expect(shellRuns('. "$HERE/lib.sh"\n', 'lib.sh')).toBe(true);
    expect(shellRuns('sudo -E sh /opt/k/scripts/k3s.sh start\n', 'k3s.sh')).toBe(true);
  });

  it('takes a script as run straight by its path, through a variable set to it, or a loop over it', () => {
    expect(shellRuns('"$(dirname "$0")/root-ready.sh" wait\n', 'root-ready.sh')).toBe(true);
    expect(shellRuns('ROOT_READY_SH="${HERE}/root-ready.sh"\nmain() {\n  [ -f "$ROOT_READY_SH" ] || ROOT_READY_SH="scripts/root-node/root-ready.sh"\n  [ -f "$ROOT_READY_SH" ] || die "root-ready.sh is not beside this update.sh"\n  source "$ROOT_READY_SH"\n}\n', 'root-ready.sh')).toBe(true);
    expect(shellRuns('ROOT_READY_SH="${HERE}/root-ready.sh"\n[ -f "$ROOT_READY_SH" ] || die "missing"\n', 'root-ready.sh')).toBe(false);
    expect(shellRuns('for step in packages.sh units.sh; do\n  bash "$HERE/$step"\ndone\n', 'units.sh')).toBe(true);
  });

  it('takes a script as run inside a command substitution within quotes, as an assignment\'s value', () => {
    expect(shellRuns('  SYSTEM="$(bash "${HERE}/almalinux.sh" /etc/os-release 2>&1)" || die "$SYSTEM"\n', 'almalinux.sh')).toBe(true);
    expect(shellRuns('  renamed="$(bash "$ROOT_TLS_SH" .env 2>&1)" || die "$renamed"\n', 'almalinux.sh')).toBe(false);
    expect(shellRuns('  echo "the system is $(uname -r), see almalinux.sh"\n', 'almalinux.sh')).toBe(false);
  });

  it('takes a TypeScript or JavaScript file as run by npx tsx, tsx or node, past their flags', () => {
    expect(shellRuns('  COMPOSE_ENV="$COMPOSE_ENV" npx tsx scripts/root-node/dns.ts setup || die "no DNS"\n', 'dns.ts')).toBe(true);
    expect(shellRuns('npm ci --ignore-scripts && node scripts/fix-dnd-kit-hoisting.js\n', 'fix-dnd-kit-hoisting.js')).toBe(true);
    expect(shellRuns('node --import tsx src/index.ts\n', 'src/index.ts')).toBe(true);
    expect(shellRuns('  node -e \'console.log(1)\' dns.ts\n', 'seed-all.ts')).toBe(false);
  });

  it('takes a compose file as run when docker compose is given it', () => {
    expect(shellRuns('  docker compose -f docker-compose.mail.yml up -d\n', 'docker-compose.mail.yml')).toBe(true);
    expect(shellRuns('  docker compose --file "$HERE/docker-compose.caddy.yml" up -d\n', 'docker-compose.caddy.yml')).toBe(true);
    expect(shellRuns('  docker compose -f docker-compose.mail.yml up -d\n', 'docker-compose.caddy.yml')).toBe(false);
  });

  it('does not take a script whose name only ends the same as another\'s as run', () => {
    expect(shellRuns('bash "$HERE/self-update.sh"\n', 'update.sh')).toBe(false);
  });

  it('takes a script as run when it is copied to where it runs, run over ssh or by a unit the file writes', () => {
    expect(shellRuns('cp "$REPO_DIR/scripts/root-node/update.sh" "$REPO_DIR/scripts/root-node/lab.sh" "$copy"\n', 'update.sh')).toBe(true);
    expect(shellRuns('ssh -o BatchMode=yes "$target" "sudo bash $REPO/scripts/root-node/release-watch.sh $tag"\n', 'release-watch.sh')).toBe(true);
    expect(shellRuns('cat > "$UNIT" <<EOF\n[Service]\nExecStart=/bin/bash ${REPO_DIR}/scripts/root-node/release-watch.sh\nEOF\n', 'release-watch.sh')).toBe(true);
  });

  it('takes a bats file\'s script under test, loaded or sourced, as run', () => {
    expect(shellRuns('setup() {\n  under_test "$BATS_TEST_DIRNAME/../root-ready.sh"\n}\n', 'root-ready.sh')).toBe(true);
    expect(shellRuns('  source "$BATS_TEST_DIRNAME/../root-ready.sh"\n', 'root-ready.sh')).toBe(true);
    expect(shellRuns('  assert_output "No repo at ${REPO_DIR}. Run bootstrap.sh first."\n', 'bootstrap.sh')).toBe(false);
  });
});

describe('whether code runs a script, by the calls that execute or copy it', () => {
  it('does not take a script named in an error, a message or a setting\'s description as run', () => {
    expect(codeRuns('a.ts', "throw new Error('bootstrap.sh printed no setup code for the first account');\n", 'bootstrap.sh')).toBe(false);
    expect(codeRuns('a.ts', "say('root: a disposable VM bootstrapped by the real bootstrap.sh in lab mode');\n", 'bootstrap.sh')).toBe(false);
    expect(codeRuns('a.ts', "export const KEPT = { ADMIN_SETUP_CODE: { remade: 'bootstrap.sh makes a new one' } };\n", 'bootstrap.sh')).toBe(false);
  });

  it('takes a script as run when code reads its text, which it does to send it where it runs', () => {
    expect(codeRuns('a.ts', "const INSTALLER = new URL('../../scripts/root-node/install-root.sh', import.meta.url);\nconst overSsh = async () => ({ installer: await readFile(INSTALLER, 'utf8'), run: runScriptOverSsh });\n", 'install-root.sh')).toBe(true);
  });

  it('takes a script as run when a call spawns, executes or copies it, through the paths and names built from it', () => {
    expect(codeRuns('a.ts', "const ran = spawnScript(join(ROOT_NODE, 'update.sh'), ['v2026.10.30'], { encoding: 'utf8' });\n", 'update.sh')).toBe(true);
    expect(codeRuns('a.ts', "if (kind !== 'checkout') copyFileSync(join(ROOT_NODE, 'root-ready.sh'), join(scripts, 'root-ready.sh'));\n", 'root-ready.sh')).toBe(true);
    expect(codeRuns('a.ts', "const UNITS = new URL('../../scripts/root-node/units.sh', import.meta.url).pathname;\nit('runs', () => { spawnSync('bash', [UNITS]); });\n", 'units.sh')).toBe(true);
    expect(codeRuns('a.ts', "for (const name of ['lab.sh', 'root-ready.sh']) cpSync(join(from, name), join(to, name));\n", 'root-ready.sh')).toBe(true);
  });

  it('takes a script as run when a command in a string runs it, sent over ssh or kept to run later', () => {
    expect(codeRuns('a.ts', 'const child = spawn(\'ssh\', [...sshArgs(vm), `sudo REPO_DIR=${R} bash ${R}/scripts/root-node/root-ready.sh wait`]);\n', 'root-ready.sh')).toBe(true);
    expect(codeRuns('a.ts', 'export const steps = (r: string) => [`bash ${r}/scripts/root-node/bootstrap.sh > /tmp/b.log 2>&1 || { tail -60 /tmp/b.log; exit 1; }`];\n', 'bootstrap.sh')).toBe(true);
  });
});

describe('whether a file runs an npm script, by the commands and calls that run it', () => {
  it('takes npm run of that script in a shell command as run, never one named in a message or another script sharing its start', () => {
    expect(npmRuns('scripts/a.sh', 'cd "$TOP" && npm run dev\n', 'dev')).toBe(true);
    expect(npmRuns('scripts/a.sh', 'sudo -E npm run --silent dev -- --fresh\n', 'dev')).toBe(true);
    expect(npmRuns('scripts/a.sh', 'echo "start it with npm run dev"\n', 'dev')).toBe(false);
    expect(npmRuns('scripts/a.sh', 'npm run dev:reset\n', 'dev')).toBe(false);
  });

  it('takes npm run of that script as run in code only when a running call is handed it', () => {
    expect(npmRuns('tests/lib/a.ts', "spawnSync('npm', ['run', 'dev'], { cwd });\n", 'dev')).toBe(true);
    expect(npmRuns('tests/lib/a.ts', "execSync('npm run dev');\n", 'dev')).toBe(true);
    expect(npmRuns('tests/lib/a.ts', "throw new Error('start it with COUPLING_LIVE=1 npm run dev');\n", 'dev')).toBe(false);
    expect(npmRuns('tests/lib/a.ts', "spawnSync('npm', ['run', 'dev:reset']);\n", 'dev')).toBe(false);
  });
});
