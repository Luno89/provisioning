import { describe, expect, it } from 'vitest';
import { cachePlaces, CACHE_SETTINGS, namedLikeASecret, secretPlaces, startupPlaces } from './home-places.js';

const HOME = '/home/ada';
const hidden = (env: Record<string, string> = {}): string[] => secretPlaces(env, HOME).map((place) => place.at);
const inHome = (...places: string[]): string[] => places.map((place) => `${HOME}/${place}`);

describe('the places in a home known to hold secrets', () => {
  it('are its keys, its cloud, cluster and registry sign-ins, its browsers, its password managers, its history and its desktop\'s cookies', () => {
    const all = hidden();
    for (const one of inHome(
      '.ssh', '.gnupg',
      '.aws', '.config/gcloud', '.azure', '.okta', '.oci', '.config/doctl', '.vault-token', '.terraform.d/credentials.tfrc.json', '.terraformrc', '.databrickscfg', '.pgpass', '.config/op',
      '.kube', '.docker', '.config/containers/auth.json',
      '.git-credentials', '.config/git/credentials', '.netrc', '.config/gh', '.npmrc', '.pypirc', '.cargo/credentials', '.cargo/credentials.toml', '.gradle/gradle.properties', '.m2/settings.xml', '.m2/settings-security.xml',
      '.mozilla', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware', '.config/microsoft-edge', '.config/vivaldi', 'snap/firefox', 'snap/chromium', '.var/app/org.mozilla.firefox', '.var/app/com.google.Chrome',
      '.password-store', '.local/share/keyrings', '.pki', '.config/keepassxc', '.config/Bitwarden', '.config/1Password',
      '.bash_history', '.zsh_history', '.local/share/fish/fish_history', '.python_history', '.node_repl_history', '.lesshst', '.psql_history', '.mysql_history',
      '.Xauthority',
    )) expect(all, one).toContain(one);
  });

  it('show, of the SSH folder, only what holds no secret', () => {
    expect(secretPlaces({}, HOME).find((place) => place.at === `${HOME}/.ssh`)?.shows).toEqual(['known_hosts', 'allowed_signers', '*.pub']);
    expect(secretPlaces({}, HOME).filter((place) => place.shows.length > 0)).toHaveLength(1);
  });

  it('are also wherever the person\'s environment moved them, beside where they are by default', () => {
    const moved: Array<[Record<string, string>, string[]]> = [
      [{ GNUPGHOME: '/data/gpg' }, ['/data/gpg', `${HOME}/.gnupg`]],
      [{ KUBECONFIG: `${HOME}/one.yaml:/data/two.yaml` }, [`${HOME}/one.yaml`, '/data/two.yaml', `${HOME}/.kube`]],
      [{ AWS_CONFIG_FILE: '/data/aws' }, ['/data/aws']],
      [{ AWS_SHARED_CREDENTIALS_FILE: '/data/keys' }, ['/data/keys']],
      [{ DOCKER_CONFIG: '/data/docker' }, ['/data/docker']],
      [{ CARGO_HOME: '/data/cargo' }, ['/data/cargo/credentials', '/data/cargo/credentials.toml', `${HOME}/.cargo/credentials`]],
      [{ NPM_CONFIG_USERCONFIG: '/data/npmrc' }, ['/data/npmrc']],
      [{ npm_config_userconfig: '/data/npmrc' }, ['/data/npmrc']],
      [{ GIT_CONFIG_GLOBAL: '/data/git/config' }, ['/data/git/.git-credentials', `${HOME}/.git-credentials`]],
      [{ GOOGLE_APPLICATION_CREDENTIALS: '/data/key.json' }, ['/data/key.json']],
      [{ XDG_CONFIG_HOME: '/data/config' }, ['/data/config/gcloud', '/data/config/gh', `${HOME}/.config/gh`]],
      [{ XDG_DATA_HOME: '/data/share' }, ['/data/share/keyrings', '/data/share/fish/fish_history']],
      [{ HISTFILE: '/data/history' }, ['/data/history']],
    ];
    for (const [env, places] of moved) for (const place of places) expect(hidden(env), `${JSON.stringify(env)} ${place}`).toContain(place);
  });

  it('are not taken from a setting that names no place', () => {
    expect(hidden({ LESSHISTFILE: '-', KUBECONFIG: '', GNUPGHOME: 'relative' })).toEqual(hidden());
  });

  it('include, at the top of the home, files named as environment files and password databases are', () => {
    for (const name of ['.env', '.env.local', '.env.production', 'Passwords.kdbx']) expect(namedLikeASecret(name), name).toBe(true);
    for (const name of ['.envrc', 'env', 'notes.env', '.bashrc', 'kdbx']) expect(namedLikeASecret(name), name).toBe(false);
  });
});

describe('the caches a build writes in the home', () => {
  it('are each toolchain\'s own, never the folder that holds its settings, its sign-in or its programs', () => {
    expect(cachePlaces({}, HOME).sort()).toEqual(inHome(
      '.cache/ccache', '.cache/go-build', '.cache/pip', '.cache/pnpm', '.cache/sccache', '.cache/uv', '.cache/yarn', '.cargo/git', '.cargo/registry', '.ccache',
      '.gradle/.tmp', '.gradle/caches', '.gradle/daemon', '.gradle/native', '.gradle/wrapper', '.local/share/pnpm/store', '.m2/repository', '.npm', '.yarn/berry/cache', 'go/pkg/mod', 'go/pkg/sumdb',
    ).sort());
  });

  it('are where the person\'s environment moved them, and not where they would be by default', () => {
    const moved: Array<[Record<string, string>, string[], string]> = [
      [{ CARGO_HOME: '/data/cargo' }, ['/data/cargo/registry', '/data/cargo/git'], '.cargo/registry'],
      [{ GOPATH: '/data/go:/data/more' }, ['/data/go/pkg/mod', '/data/more/pkg/mod', '/data/go/pkg/sumdb'], 'go/pkg/mod'],
      [{ GOPATH: '/data/go', GOMODCACHE: '/data/mod' }, ['/data/mod', '/data/go/pkg/sumdb'], 'go/pkg/mod'],
      [{ GOCACHE: '/data/build' }, ['/data/build'], '.cache/go-build'],
      [{ npm_config_cache: '/data/npm' }, ['/data/npm'], '.npm'],
      [{ PIP_CACHE_DIR: '/data/pip' }, ['/data/pip'], '.cache/pip'],
      [{ UV_CACHE_DIR: '/data/uv' }, ['/data/uv'], '.cache/uv'],
      [{ GRADLE_USER_HOME: '/data/gradle' }, ['/data/gradle/caches', '/data/gradle/wrapper'], '.gradle/caches'],
      [{ XDG_CACHE_HOME: '/data/cache' }, ['/data/cache/uv', '/data/cache/go-build', '/data/cache/pip'], '.cache/uv'],
    ];
    for (const [env, places, left] of moved) {
      const caches = cachePlaces(env, HOME);
      for (const place of places) expect(caches, `${JSON.stringify(env)} ${place}`).toContain(place);
      expect(caches, JSON.stringify(env)).not.toContain(`${HOME}/${left}`);
    }
  });

  it('are named by settings a tool run for an agent is given, so it writes where the person moved them', () => {
    for (const name of ['CARGO_HOME', 'RUSTUP_HOME', 'GOPATH', 'GOMODCACHE', 'GOCACHE', 'npm_config_cache', 'PIP_CACHE_DIR', 'UV_CACHE_DIR', 'GRADLE_USER_HOME']) expect(CACHE_SETTINGS, name).toContain(name);
    expect(CACHE_SETTINGS.filter((name) => /TOKEN|KEY|SECRET|PASS|CRED/i.test(name))).toEqual([]);
  });
});

describe('what runs as the person when they next open a shell', () => {
  it('is known by name, wherever it was moved to', () => {
    for (const one of inHome('.bashrc', '.profile', '.zshrc', '.config/fish', '.gitconfig', '.config/systemd', '.config/autostart')) expect(startupPlaces({}, HOME), one).toContain(one);
    expect(startupPlaces({ ZDOTDIR: '/data/zsh' }, HOME)).toContain('/data/zsh/.zshrc');
    expect(startupPlaces({ GIT_CONFIG_GLOBAL: '/data/gitconfig' }, HOME)).toContain('/data/gitconfig');
  });
});
