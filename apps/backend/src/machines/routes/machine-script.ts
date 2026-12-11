import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { asyncRoute } from '../../platform/index.js';
import { renderMachineScript } from '../lib/machines.js';

export function machineScriptRouter(deps: { repoRoot: string; publicUrl: string }): Router {
  const router = Router();

  router.get('/', asyncRoute(async (_req, res) => {
    const [installer, fetched] = await Promise.all([
      fs.readFile(path.join(deps.repoRoot, 'scripts/machine/machine.sh'), 'utf8'),
      fs.readFile(path.join(deps.repoRoot, 'scripts/lib/fetched.sh'), 'utf8'),
    ]);
    res.type('text/x-shellscript').send(renderMachineScript(installer, fetched, deps.publicUrl));
  }));

  return router;
}
