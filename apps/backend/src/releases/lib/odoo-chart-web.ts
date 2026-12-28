import { createHash } from 'node:crypto';
import { ODOO_CHART_FILES } from './odoo-chart-template.js';
import { CHART_DIR } from './odoo-release.js';

export type ChartFiles = Record<string, string>;

const ROUTE_BEFORE = `${CHART_DIR}/templates/ingress.yaml`;
const ROUTE_BEFORE_SHA256 = 'f248116a1280eddff0061652f7c2226a88a02c85627f3783359cf6c6d921beec';
const WEB_FILE = `${CHART_DIR}/templates/web.yaml`;
const NAMES_WEB = /^\s*name:\s*["']?koala-web["']?\s*$/m;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function chartNamingItsWeb(files: ChartFiles): ChartFiles {
  if (Object.entries(files).some(([path, content]) => path.startsWith(`${CHART_DIR}/templates/`) && NAMES_WEB.test(content))) return files;
  const { [ROUTE_BEFORE]: before, ...rest } = files;
  if (before !== undefined && sha256(before) !== ROUTE_BEFORE_SHA256) {
    throw new Error(`${ROUTE_BEFORE} was changed in this project, and it makes a route Koala no longer uses, so the release stops before it takes the app off its address. Delete the file and Koala adds its own web.yaml, or keep what you added in a file of its own`);
  }
  const web = ODOO_CHART_FILES.find((file) => file.path === WEB_FILE);
  if (!web) throw new Error(`Koala's Odoo chart has no ${WEB_FILE}`);
  return { ...rest, [WEB_FILE]: web.content };
}
