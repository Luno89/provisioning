import { describe, expect, it } from 'vitest';
import { ODOO_20_VARS } from '../../projects/lib/project-templates.js';
import { MECHANICS_CHECKS } from './mechanics.js';

describe('the Odoo module check', () => {
  it('holds the approved tree\'s Dockerfile to the Odoo 20 image Koala pins, as the template writes it', () => {
    const check = MECHANICS_CHECKS().find((scenario) => scenario.id === 'mechanics-odoo-module')!;
    const approving = check.then!.find((step) => step.name === 'approving the plan')!;
    const dockerfile = approving.expect!.repository!.files.find((file) => file.path === 'Dockerfile')!;
    expect(dockerfile.contains).toEqual([`FROM ${ODOO_20_VARS.odooImage}`]);
  });
});
