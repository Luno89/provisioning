import fs from 'fs/promises';
import path from 'path';
import { Router } from 'express';
import { machineScript } from '@koala/provision';
import { asyncRoute } from '../../platform/index.js';

export function machineScriptRoute(repoRoot: string, publicUrl: string): Router {
  const router = Router();
  router.get('/', asyncRoute(async (_req, res) => {
    const [template, fetched] = await Promise.all([
      fs.readFile(path.join(repoRoot, 'scripts/machine/machine.sh'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'scripts/lib/fetched.sh'), 'utf8'),
    ]);
    res.type('text/x-shellscript').send(machineScript(template, fetched, publicUrl));
  }));
  return router;
}
