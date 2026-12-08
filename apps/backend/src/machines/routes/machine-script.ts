import { Router } from 'express';
import { asyncRoute } from '../../platform/index.js';
import type { MachineBundle } from '../services/MachineBundle.js';

export function machineScriptRoute(bundle: Pick<MachineBundle, 'joinScript'>, publicUrl: string): Router {
  const router = Router();
  router.get('/', asyncRoute(async (_req, res) => {
    res.type('text/x-shellscript').send(await bundle.joinScript(publicUrl));
  }));
  return router;
}
