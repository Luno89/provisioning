const SETUP = [
  'until pg_isready -q; do sleep 1; done',
  'made="$(psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = \'$PGDATABASE\'")"',
  'if [ "$made" = "1" ] && [ "$(psql -tAc "SELECT to_regclass(\'public.ir_module_module\') IS NOT NULL")" = "t" ] && [ "$(psql -tAc "SELECT state FROM ir_module_module WHERE name = \'base\'")" = "installed" ]; then',
  '  echo "Odoo\'s database $PGDATABASE is already set up"',
  '  exit 0',
  'fi',
  'exec odoo -d "$PGDATABASE" -i base --without-demo --stop-after-init --no-http',
].join('\n');

export const ODOO_DATABASE_SETUP: readonly string[] = ['/bin/bash', '-ec', SETUP];

export const ODOO_FILESTORE = '/var/lib/odoo';
