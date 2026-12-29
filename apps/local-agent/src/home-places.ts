import path from 'node:path';
import type { Named } from '@koala/engine-core/processes';

interface Moved {
  by: string;
  at?: string;
  beside?: string;
  each?: true;
}

interface HomePlace {
  at: string;
  moved?: readonly Moved[];
  shows?: readonly string[];
}

export interface SecretPlace {
  at: string;
  shows: readonly string[];
}

type Entry = string | HomePlace;

const NOTHING_SECRET_IN_SSH = ['known_hosts', 'allowed_signers', '*.pub'];

const HIDDEN = {
  keys: [
    { at: '.ssh', shows: NOTHING_SECRET_IN_SSH },
    { at: '.gnupg', moved: [{ by: 'GNUPGHOME' }] },
    { at: '.config/sops', moved: [{ by: 'SOPS_AGE_KEY_FILE' }] },
  ],
  clouds: [
    { at: '.aws', moved: [{ by: 'AWS_CONFIG_FILE' }, { by: 'AWS_SHARED_CREDENTIALS_FILE' }] },
    { at: '.config/gcloud', moved: [{ by: 'CLOUDSDK_CONFIG' }, { by: 'GOOGLE_APPLICATION_CREDENTIALS' }] },
    { at: '.azure', moved: [{ by: 'AZURE_CONFIG_DIR' }] },
    '.okta',
    { at: '.oci', moved: [{ by: 'OCI_CLI_CONFIG_FILE' }] },
    '.config/doctl',
    '.vault-token',
    '.terraform.d/credentials.tfrc.json',
    { at: '.terraformrc', moved: [{ by: 'TF_CLI_CONFIG_FILE' }] },
    { at: '.databrickscfg', moved: [{ by: 'DATABRICKS_CONFIG_FILE' }] },
    { at: '.pgpass', moved: [{ by: 'PGPASSFILE' }] },
    '.my.cnf',
    { at: '.mylogin.cnf', moved: [{ by: 'MYSQL_TEST_LOGIN_FILE' }] },
    { at: '.config/op', moved: [{ by: 'OP_CONFIG_DIR' }] },
    { at: '.config/rclone', moved: [{ by: 'RCLONE_CONFIG' }] },
  ],
  clusters: [
    { at: '.kube', moved: [{ by: 'KUBECONFIG', each: true }] },
    { at: '.docker', moved: [{ by: 'DOCKER_CONFIG' }] },
    { at: '.config/containers/auth.json', moved: [{ by: 'REGISTRY_AUTH_FILE' }] },
    { at: '.config/helm/registry', moved: [{ by: 'HELM_REGISTRY_CONFIG' }] },
    { at: '.config/helm/repositories.yaml', moved: [{ by: 'HELM_REPOSITORY_CONFIG' }] },
    '.colima',
    '.lima',
    '.orbstack',
    '.rd',
  ],
  tokens: [
    { at: '.git-credentials', moved: [{ by: 'GIT_CONFIG_GLOBAL', beside: '.git-credentials' }] },
    '.config/git/credentials',
    { at: '.netrc', moved: [{ by: 'NETRC' }] },
    { at: '.config/gh', moved: [{ by: 'GH_CONFIG_DIR' }] },
    '.config/glab-cli',
    { at: '.npmrc', moved: [{ by: 'NPM_CONFIG_USERCONFIG' }, { by: 'npm_config_userconfig' }] },
    '.yarnrc.yml',
    '.pypirc',
    '.config/pypoetry/auth.toml',
    { at: '.cargo/credentials', moved: [{ by: 'CARGO_HOME', at: 'credentials' }] },
    { at: '.cargo/credentials.toml', moved: [{ by: 'CARGO_HOME', at: 'credentials.toml' }] },
    { at: '.gradle/gradle.properties', moved: [{ by: 'GRADLE_USER_HOME', at: 'gradle.properties' }] },
    '.m2/settings.xml',
    '.m2/settings-security.xml',
    '.gem/credentials',
    { at: '.config/composer/auth.json', moved: [{ by: 'COMPOSER_HOME', at: 'auth.json' }] },
    '.composer/auth.json',
    { at: '.cache/huggingface/token', moved: [{ by: 'HF_HOME', at: 'token' }, { by: 'HF_TOKEN_PATH' }] },
    { at: '.cache/huggingface/stored_tokens', moved: [{ by: 'HF_HOME', at: 'stored_tokens' }] },
  ],
  browsers: [
    '.mozilla', '.config/mozilla', '.thunderbird',
    '.config/google-chrome', '.config/google-chrome-beta', '.config/google-chrome-unstable', '.config/chromium', '.config/BraveSoftware',
    '.config/microsoft-edge', '.config/microsoft-edge-beta', '.config/microsoft-edge-dev', '.config/vivaldi', '.config/opera',
    'snap/firefox', 'snap/thunderbird', 'snap/chromium', 'snap/brave', 'snap/vivaldi', 'snap/opera',
    '.var/app/org.mozilla.firefox', '.var/app/org.mozilla.Thunderbird', '.var/app/com.google.Chrome', '.var/app/org.chromium.Chromium', '.var/app/com.brave.Browser', '.var/app/com.microsoft.Edge', '.var/app/com.vivaldi.Vivaldi',
  ],
  passwords: [
    { at: '.password-store', moved: [{ by: 'PASSWORD_STORE_DIR' }] },
    '.local/share/keyrings', '.local/share/kwalletd', '.pki',
    '.config/keepassxc', '.cache/keepassxc', 'snap/keepassxc', '.var/app/org.keepassxc.KeePassXC',
    '.config/Bitwarden', '.config/Bitwarden CLI', 'snap/bitwarden', 'snap/bw', '.var/app/com.bitwarden.desktop',
    '.config/1Password', '.1password', '.var/app/com.onepassword.OnePassword',
  ],
  history: [
    { at: '.bash_history', moved: [{ by: 'HISTFILE' }] },
    '.zsh_history', '.zsh_sessions', '.local/share/fish/fish_history', '.local/share/atuin',
    { at: '.python_history', moved: [{ by: 'PYTHON_HISTORY' }] },
    { at: '.node_repl_history', moved: [{ by: 'NODE_REPL_HISTORY' }] },
    { at: '.lesshst', moved: [{ by: 'LESSHISTFILE' }] },
    '.local/state/lesshst',
    { at: '.psql_history', moved: [{ by: 'PSQL_HISTORY' }] },
    { at: '.mysql_history', moved: [{ by: 'MYSQL_HISTFILE' }] },
    { at: '.sqlite_history', moved: [{ by: 'SQLITE_HISTORY' }] },
    { at: '.rediscli_history', moved: [{ by: 'REDISCLI_HISTFILE' }] },
  ],
  desktop: [
    { at: '.Xauthority', moved: [{ by: 'XAUTHORITY' }] },
    { at: '.ICEauthority', moved: [{ by: 'ICEAUTHORITY' }] },
  ],
} satisfies Record<string, readonly Entry[]>;

const HIDDEN_NAMES = ['.env', '.env.*', '*.kdbx'];

const CACHES: readonly Entry[] = [
  { at: '.cargo/registry', moved: [{ by: 'CARGO_HOME', at: 'registry' }] },
  { at: '.cargo/git', moved: [{ by: 'CARGO_HOME', at: 'git' }] },
  { at: '.npm', moved: [{ by: 'npm_config_cache' }, { by: 'NPM_CONFIG_CACHE' }] },
  { at: '.local/share/pnpm/store', moved: [{ by: 'npm_config_store_dir' }] },
  '.cache/pnpm',
  { at: '.cache/yarn', moved: [{ by: 'YARN_CACHE_FOLDER' }] },
  { at: '.yarn/berry/cache', moved: [{ by: 'YARN_GLOBAL_FOLDER', at: 'cache' }] },
  { at: '.cache/pip', moved: [{ by: 'PIP_CACHE_DIR' }] },
  { at: '.cache/uv', moved: [{ by: 'UV_CACHE_DIR' }] },
  { at: '.cache/go-build', moved: [{ by: 'GOCACHE' }] },
  { at: 'go/pkg/mod', moved: [{ by: 'GOMODCACHE' }, { by: 'GOPATH', at: 'pkg/mod', each: true }] },
  { at: 'go/pkg/sumdb', moved: [{ by: 'GOPATH', at: 'pkg/sumdb', each: true }] },
  ...['caches', 'wrapper', 'daemon', 'native', '.tmp'].map((at): HomePlace => ({ at: `.gradle/${at}`, moved: [{ by: 'GRADLE_USER_HOME', at }] })),
  '.m2/repository',
  { at: '.cache/ccache', moved: [{ by: 'CCACHE_DIR' }] },
  { at: '.ccache', moved: [{ by: 'CCACHE_DIR' }] },
  { at: '.cache/sccache', moved: [{ by: 'SCCACHE_DIR' }] },
];

const STARTUP: readonly Entry[] = [
  '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile',
  ...['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout'].map((at): HomePlace => ({ at, moved: [{ by: 'ZDOTDIR', at }] })),
  '.config/fish', '.config/environment.d', '.config/autostart', '.config/systemd', '.local/share/systemd', '.pam_environment',
  { at: '.gitconfig', moved: [{ by: 'GIT_CONFIG_GLOBAL' }] },
  '.config/git',
];

const MOVES_ALL_UNDER = [['.config/', 'XDG_CONFIG_HOME'], ['.local/share/', 'XDG_DATA_HOME'], ['.local/state/', 'XDG_STATE_HOME'], ['.cache/', 'XDG_CACHE_HOME']] as const;

const placeOf = (entry: Entry): HomePlace => (typeof entry === 'string' ? { at: entry } : entry);

function movedTo({ by, at, beside, each }: Moved, env: Named): string[] {
  const value = env[by] ?? '';
  return (each ? value.split(path.delimiter) : [value])
    .filter((one) => path.isAbsolute(one))
    .map((one) => (beside === undefined ? path.join(one, at ?? '') : path.join(path.dirname(one), beside)));
}

const under = (at: string, env: Named): string[] =>
  MOVES_ALL_UNDER.flatMap(([folder, by]) => (at.startsWith(folder) ? movedTo({ by, at: at.slice(folder.length) }, env) : []));

const everywhere = ({ at, moved = [] }: HomePlace, env: Named, home: string): string[] =>
  [path.join(home, at), ...under(at, env), ...moved.flatMap((one) => movedTo(one, env))];

function whereNow({ at, moved = [] }: HomePlace, env: Named, home: string): string[] {
  const named = moved.map((one) => movedTo(one, env)).find((places) => places.length > 0) ?? under(at, env);
  return named.length > 0 ? named : [path.join(home, at)];
}

export const secretPlaces = (env: Named, home: string): SecretPlace[] =>
  Object.values(HIDDEN).flatMap((entries: readonly Entry[]) => entries.map(placeOf).flatMap((place) => everywhere(place, env, home).map((at) => ({ at, shows: place.shows ?? [] }))));

export const cachePlaces = (env: Named, home: string): string[] => [...new Set(CACHES.flatMap((entry) => whereNow(placeOf(entry), env, home)))];

export const startupPlaces = (env: Named, home: string): string[] => STARTUP.flatMap((entry) => everywhere(placeOf(entry), env, home));

export const CACHE_SETTINGS: readonly string[] = [...new Set(['RUSTUP_HOME', ...CACHES.flatMap((entry) => (placeOf(entry).moved ?? []).map(({ by }) => by))])];

export const named = (name: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => {
    const [start = '', end] = pattern.split('*');
    return end === undefined ? name === pattern : name.length > start.length + end.length && name.startsWith(start) && name.endsWith(end);
  });

export const namedLikeASecret = (name: string): boolean => named(name, HIDDEN_NAMES);
