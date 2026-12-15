export const ODOO_FORMER_DB_PASSWORD = process.env.KOALA_UNUSED ?? '';

export const ODOO_ADMIN_PASSWORD_ENV = 'KOALA_ODOO_ADMIN_PASSWORD';

const SETUP = `
import os
import subprocess
import sys
import time

import psycopg2
from passlib.context import CryptContext
from psycopg2 import sql

FORMER_PASSWORD = '${ODOO_FORMER_DB_PASSWORD}'
db_name = os.environ['PGDATABASE']
user = os.environ['PGUSER']
password = os.environ['PGPASSWORD']
admin_password = os.environ['${ODOO_ADMIN_PASSWORD_ENV}']
if not password or not admin_password:
    sys.exit("Odoo's setup has no Postgres or administrator password from its deploy")

while subprocess.run(['pg_isready', '-q']).returncode != 0:
    time.sleep(1)

try:
    server = psycopg2.connect(dbname='postgres')
except psycopg2.OperationalError as refused:
    if 'password authentication failed' not in str(refused):
        raise
    try:
        server = psycopg2.connect(dbname='postgres', password=FORMER_PASSWORD)
    except psycopg2.OperationalError as former:
        sys.exit("Postgres refuses both this deploy's password and the fixed one Koala used before: " + str(former).strip())
    server.autocommit = True
    with server.cursor() as cursor:
        cursor.execute(sql.SQL('ALTER ROLE {} PASSWORD %s').format(sql.Identifier(user)), (password,))
    server.close()
    print("Moved Postgres off the fixed password Koala used before onto this deploy's own")
    server = psycopg2.connect(dbname='postgres')

server.autocommit = True
with server.cursor() as cursor:
    cursor.execute('SELECT 1 FROM pg_database WHERE datname = %s', (db_name,))
    made = cursor.fetchone() is not None
server.close()

installed = False
if made:
    database = psycopg2.connect()
    with database.cursor() as cursor:
        cursor.execute("SELECT to_regclass('public.ir_module_module') IS NOT NULL")
        if cursor.fetchone()[0]:
            cursor.execute("SELECT state FROM ir_module_module WHERE name = 'base'")
            row = cursor.fetchone()
            installed = row is not None and row[0] == 'installed'
    database.close()

if installed:
    print("Odoo's database %s is already set up" % db_name)
else:
    subprocess.run(['odoo', '-d', db_name, '-i', 'base', '--without-demo', '--stop-after-init', '--no-http'], check=True)

hashing = CryptContext(['pbkdf2_sha512', 'plaintext'], deprecated=['plaintext'])
database = psycopg2.connect()
with database, database.cursor() as cursor:
    cursor.execute("SELECT u.id, u.password FROM res_users u JOIN ir_model_data d ON d.res_id = u.id AND d.model = 'res.users' WHERE d.module = 'base' AND d.name = 'user_admin'")
    row = cursor.fetchone()
    if row is None:
        sys.exit("Odoo's database %s has no administrator (base.user_admin)" % db_name)
    admin_id, hashed = row
    if not hashed or hashing.verify('admin', hashed):
        cursor.execute('UPDATE res_users SET password = %s WHERE id = %s', (CryptContext(['pbkdf2_sha512']).hash(admin_password), admin_id))
        print("Set Odoo's administrator password to this deploy's own")
database.close()
`;

export const ODOO_DATABASE_SETUP: readonly string[] = ['python3', '-c', SETUP];

export const ODOO_FILESTORE = '/var/lib/odoo';
