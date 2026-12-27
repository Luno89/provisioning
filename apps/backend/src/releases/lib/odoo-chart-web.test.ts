import { describe, expect, it } from 'vitest';
import { CHART_BEFORE_WEB } from '../testing/chart-before-web.js';
import { ODOO_CHART_FILES } from './odoo-chart-template.js';
import { chartNamingItsWeb } from './odoo-chart-web.js';

const ROUTES = 'deploy/chart/templates/ingress.yaml';
const WEB = 'deploy/chart/templates/web.yaml';
const now = Object.fromEntries(ODOO_CHART_FILES.map((file) => [file.path, file.content]));
const { [WEB]: web, ...rest } = now;

describe('the chart a project\'s build is released with', () => {
  it('is the project\'s own when it names its web Service, whatever else the project changed in it', () => {
    const own = { ...now, 'deploy/chart/templates/extra.yaml': 'kind: ConfigMap\n' };
    expect(chartNamingItsWeb(own)).toEqual(own);
  });

  it('gets Koala\'s own naming in place of the route a project made earlier still carries, so a release, a roll back or a new sign-in keeps its app answering', () => {
    expect(chartNamingItsWeb({ ...rest, [ROUTES]: CHART_BEFORE_WEB })).toEqual(now);
    expect(web).toContain('name: koala-web');
  });

  it('gets it too when the project removed that route', () => {
    expect(chartNamingItsWeb(rest)).toEqual(now);
  });

  it('is refused when the project changed that route itself, since Koala would lose the change, saying what to do', () => {
    expect(() => chartNamingItsWeb({ ...rest, [ROUTES]: `${CHART_BEFORE_WEB}# ours\n` })).toThrow(
      'deploy/chart/templates/ingress.yaml was changed in this project, and it makes a route Koala no longer uses, so the release stops before it takes the app off its address. Delete the file and Koala adds its own web.yaml, or keep what you added in a file of its own',
    );
  });
});
