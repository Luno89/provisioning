import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'koala-test-home-'));
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(homedir(), '.cache', 'ms-playwright');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.npm_config_update_notifier = 'false';
delete process.env.KUBECONFIG;
process.env.GIT_AUTHOR_NAME ??= 'Koala Test';
process.env.GIT_AUTHOR_EMAIL ??= 'test@koala.test';
process.env.GIT_COMMITTER_NAME ??= 'Koala Test';
process.env.GIT_COMMITTER_EMAIL ??= 'test@koala.test';

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});
