export const ODOO_OIDC_ADDON_NAME = 'koala_oidc';

export const ODOO_OIDC_ADDON_FILES: Readonly<Record<string, string>> = {
  '__manifest__.py': `{
    'name': 'Koala OpenID Connect',
    'version': '20.0.1.0.0',
    'author': 'Koala',
    'category': 'Authentication',
    'summary': 'Sign in through Koala root using OpenID Connect (Authorization Code + PKCE S256 + RS256)',
    'depends': ['base', 'web', 'auth_oauth'],
    'data': [],
    'installable': True,
    'auto_install': False,
    'license': 'LGPL-3',
}
`,
  '__init__.py': `from . import models
from . import controllers
`,
  'models.py': `import base64
import json
import logging
import os
import time

import requests
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from odoo import api, fields, models
from odoo.exceptions import AccessDenied

_logger = logging.getLogger(__name__)


def _b64url_decode(segment):
    pad = '=' * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + pad)


def _rsa_key_from_jwk(jwk):
    n = int.from_bytes(_b64url_decode(jwk['n']), 'big')
    e = int.from_bytes(_b64url_decode(jwk['e']), 'big')
    return rsa.RSAPublicNumbers(e, n).public_key()


def _verify_rs256_jwt(token, jwks_uri, expected_issuer, expected_aud, expected_nonce):
    parts = token.split('.')
    if len(parts) != 3:
        raise AccessDenied('Malformed OIDC id_token')
    header = json.loads(_b64url_decode(parts[0]).decode('utf-8'))
    payload = json.loads(_b64url_decode(parts[1]).decode('utf-8'))
    signature = _b64url_decode(parts[2])

    if header.get('alg') != 'RS256':
        raise AccessDenied('Unsupported OIDC id_token algorithm')

    jwks_resp = requests.get(jwks_uri, timeout=15)
    jwks_resp.raise_for_status()
    keys = jwks_resp.json().get('keys', [])
    kid = header.get('kid')
    matched = [k for k in keys if k.get('kty') == 'RSA' and (not kid or k.get('kid') == kid)]
    if not matched:
        raise AccessDenied('No matching signing key in JWKS')

    signing_input = (parts[0] + '.' + parts[1]).encode('ascii')
    verified = False
    for jwk in matched:
        try:
            _rsa_key_from_jwk(jwk).verify(signature, signing_input, padding.PKCS1v15(), hashes.SHA256())
            verified = True
            break
        except Exception:
            continue
    if not verified:
        raise AccessDenied('Invalid OIDC id_token signature')

    now = int(time.time())
    if payload.get('iss') != expected_issuer:
        raise AccessDenied('OIDC issuer mismatch')
    aud = payload.get('aud')
    aud_ok = aud == expected_aud or (isinstance(aud, list) and expected_aud in aud)
    if not aud_ok:
        raise AccessDenied('OIDC audience mismatch')
    if not isinstance(payload.get('exp'), (int, float)) or payload['exp'] < now - 60:
        raise AccessDenied('OIDC id_token expired')
    if expected_nonce and payload.get('nonce') != expected_nonce:
        raise AccessDenied('OIDC nonce mismatch')
    if not payload.get('sub'):
        raise AccessDenied('OIDC id_token missing subject')
    return payload


class AuthOauthProvider(models.Model):
    _inherit = 'auth.oauth.provider'

    oidc_flow = fields.Selection(
        [('oauth2', 'OAuth2 Token'), ('oidc_code', 'OIDC Authorization Code (PKCE)')],
        default='oauth2',
        required=True,
    )
    token_endpoint = fields.Char()
    jwks_uri = fields.Char()
    issuer = fields.Char()
    autologin = fields.Boolean(default=False)


class ResUsers(models.Model):
    _inherit = 'res.users'

    @api.model
    def auth_oauth(self, provider, params):
        oauth_provider = self.env['auth.oauth.provider'].sudo().browse(provider)
        if oauth_provider.oidc_flow != 'oidc_code':
            return super().auth_oauth(provider, params)

        code = params.get('code')
        if not code:
            raise AccessDenied('Missing authorization code')

        client_secret = (os.environ.get('KOALA_OIDC_CLIENT_SECRET') or '').strip()
        if not client_secret:
            raise AccessDenied('OIDC client secret is not configured')

        code_verifier = params.get('_oidc_code_verifier')
        redirect_uri = params.get('_oidc_redirect_uri')
        expected_nonce = params.get('_oidc_nonce')
        if not code_verifier or not redirect_uri:
            raise AccessDenied('Missing OIDC PKCE session state')

        token_resp = requests.post(
            oauth_provider.token_endpoint,
            data={
                'grant_type': 'authorization_code',
                'code': code,
                'redirect_uri': redirect_uri,
                'code_verifier': code_verifier,
            },
            auth=(oauth_provider.client_id, client_secret),
            timeout=15,
        )
        if not token_resp.ok:
            _logger.warning('Koala OIDC token exchange failed (%s)', token_resp.status_code)
            raise AccessDenied('OIDC token exchange failed')

        token_body = token_resp.json()
        id_token = token_body.get('id_token')
        access_token = token_body.get('access_token') or id_token
        if not id_token:
            raise AccessDenied('OIDC token response missing id_token')

        claims = _verify_rs256_jwt(
            id_token,
            oauth_provider.jwks_uri,
            oauth_provider.issuer,
            oauth_provider.client_id,
            expected_nonce,
        )
        validation = {
            'user_id': claims['sub'],
            'sub': claims['sub'],
            'email': claims.get('email'),
            'name': claims.get('name') or claims.get('email'),
        }
        signin_params = dict(params)
        signin_params['access_token'] = access_token
        login = self._auth_oauth_signin(provider, validation, signin_params)
        if not login:
            raise AccessDenied('OIDC user not linked')
        return (self.env.cr.dbname, login, access_token)
`,
  'controllers.py': `import base64
import hashlib
import hmac
import json
import secrets

import werkzeug.urls
from werkzeug.exceptions import BadRequest

from odoo import SUPERUSER_ID
from odoo.exceptions import AccessDenied
from odoo.http import request, route
from odoo.http.router import db_filter
from odoo.http.session import authenticate
from odoo.tools.misc import clean_context

from odoo.addons.auth_oauth.controllers.main import OAuthController, OAuthLogin
from odoo.addons.web.controllers.utils import _get_login_redirect_url, ensure_db


def _pkce_pair():
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode('ascii')).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')
    return verifier, challenge


class KoalaOidcLogin(OAuthLogin):
    def list_providers(self):
        providers = super().list_providers()
        records = request.env['auth.oauth.provider'].sudo().search([('enabled', '=', True)])
        by_id = {rec.id: rec for rec in records}
        for provider in providers:
            rec = by_id.get(provider['id'])
            if not rec or rec.oidc_flow != 'oidc_code':
                continue
            return_url = request.httprequest.url_root.rstrip('/') + '/auth_oauth/signin'
            verifier, challenge = _pkce_pair()
            nonce = secrets.token_urlsafe(24)
            csrf = secrets.token_urlsafe(24)
            state = self.get_state(provider)
            state['k'] = csrf
            request.session['koala_oidc_state'] = {
                'k': csrf,
                'verifier': verifier,
                'nonce': nonce,
                'redirect_uri': return_url,
            }
            params = {
                'response_type': 'code',
                'client_id': rec.client_id,
                'redirect_uri': return_url,
                'scope': rec.scope or 'openid profile email',
                'state': json.dumps(state),
                'nonce': nonce,
                'code_challenge': challenge,
                'code_challenge_method': 'S256',
            }
            provider['auth_link'] = '%s?%s' % (rec.auth_endpoint, werkzeug.urls.url_encode(params))
            provider['autologin'] = bool(rec.autologin)
        return providers

    @route()
    def web_login(self, *args, **kw):
        ensure_db()
        if (
            request.httprequest.method == 'GET'
            and not request.session.uid
            and not request.params.get('oauth_error')
            and not request.params.get('error')
            and not request.params.get('no_autologin')
        ):
            providers = self.list_providers()
            auto = [p for p in providers if p.get('autologin') and p.get('auth_link')]
            if len(auto) == 1:
                resp = request.redirect(auto[0]['auth_link'], 303, local=False)
                resp.autocorrect_location_header = False
                return resp
        return super().web_login(*args, **kw)


class KoalaOidcController(OAuthController):
    @route('/auth_oauth/signin', type='http', auth='none', readonly=False)
    def signin(self, **kw):
        raw_state = kw.get('state')
        if not raw_state:
            return super().signin(**kw)
        try:
            state = json.loads(raw_state)
        except Exception:
            return BadRequest()

        dbname = state.get('d')
        if not dbname or not db_filter([dbname]):
            return BadRequest()
        ensure_db(db=dbname)

        provider_id = state.get('p')
        oauth_provider = request.env['auth.oauth.provider'].sudo().browse(provider_id)
        if not oauth_provider.exists() or oauth_provider.oidc_flow != 'oidc_code':
            return super().signin(**kw)

        saved = request.session.pop('koala_oidc_state', None)
        if (
            not isinstance(saved, dict)
            or not state.get('k')
            or not saved.get('k')
            or not hmac.compare_digest(str(saved['k']), str(state['k']))
        ):
            resp = request.redirect('/web/login?oauth_error=3', 303)
            resp.autocorrect_location_header = False
            return resp

        if kw.get('error'):
            resp = request.redirect('/web/login?oauth_error=3', 303)
            resp.autocorrect_location_header = False
            return resp

        enriched = dict(kw)
        enriched['_oidc_code_verifier'] = saved.get('verifier')
        enriched['_oidc_nonce'] = saved.get('nonce')
        enriched['_oidc_redirect_uri'] = saved.get('redirect_uri')

        request.update_context(**clean_context(state.get('c', {})))
        try:
            _, login, key = request.env['res.users'].with_user(SUPERUSER_ID).auth_oauth(provider_id, enriched)
            request.env.cr.commit()
            redirect = werkzeug.urls.url_unquote_plus(state['r']) if state.get('r') else '/odoo'
            credential = {'login': login, 'token': key, 'type': 'oauth_token'}
            auth_info = authenticate(request.session, request.env, credential)
            resp = request.redirect(_get_login_redirect_url(auth_info['uid'], redirect), 303)
            resp.autocorrect_location_header = False
            return resp
        except AccessDenied:
            resp = request.redirect('/web/login?oauth_error=3', 303)
            resp.autocorrect_location_header = False
            return resp
`,
};

export const ODOO_SIGN_IN_SETUP_SCRIPT = `python3 - <<'KOALA_ODOO_SETUP_PY'
import json
import os
import subprocess
import time
import urllib.request
import psycopg2

db_name = os.environ.get('KOALA_ODOO_DB') or os.environ.get('PGDATABASE') or 'odoo'
db_host = os.environ.get('HOST') or os.environ.get('PGHOST') or 'db'
db_port = os.environ.get('PORT') or os.environ.get('PGPORT') or '5432'
db_user = os.environ.get('USER') or os.environ.get('PGUSER') or 'odoo'
db_password = os.environ.get('PASSWORD') or os.environ.get('PGPASSWORD') or ''

discovery_url = os.environ['KOALA_OIDC_DISCOVERY_URL']
with urllib.request.urlopen(discovery_url, timeout=15) as resp:
    disc = json.loads(resp.read().decode('utf-8'))

auth_endpoint = disc['authorization_endpoint']
token_endpoint = disc['token_endpoint']
jwks_uri = disc['jwks_uri']
userinfo_endpoint = disc.get('userinfo_endpoint') or token_endpoint

db_flags = ['--db_host', db_host, '--db_port', db_port, '--db_user', db_user]
if db_password:
    db_flags += ['--db_password', db_password]

def db_module_states():
    try:
        conn = psycopg2.connect(host=db_host, port=int(db_port), user=db_user, password=db_password, dbname=db_name)
    except psycopg2.OperationalError:
        return 'no-db', None
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT to_regclass('public.ir_module_module')")
            if cur.fetchone()[0] is None:
                return 'initializing', None
            cur.execute("SELECT name, state FROM ir_module_module WHERE name IN ('base', 'koala_oidc')")
            rows = dict(cur.fetchall())
            return rows.get('base', 'initializing'), rows.get('koala_oidc')
    finally:
        conn.close()

deadline = time.time() + 120
base_state, oidc_state = db_module_states()
while base_state in ('initializing', 'to install', 'to upgrade') and time.time() < deadline:
    time.sleep(2)
    base_state, oidc_state = db_module_states()

if base_state == 'no-db':
    subprocess.run(
        ['odoo', '-d', db_name, *db_flags, '-i', 'base,web,auth_oauth,koala_oidc', '--without-demo', '--stop-after-init', '--no-http'],
        check=True,
    )
elif oidc_state != 'installed':
    subprocess.run(
        ['odoo', '-d', db_name, *db_flags, '-i', 'auth_oauth,koala_oidc', '--without-demo', '--stop-after-init', '--no-http'],
        check=True,
    )

shell_code = """
import os
provider_model = env['auth.oauth.provider'].sudo()
existing = provider_model.search([('name', '=', 'Koala')], limit=1)
vals = {
    'name': 'Koala',
    'client_id': os.environ['KOALA_OIDC_CLIENT_ID'],
    'auth_endpoint': os.environ['KOALA_OIDC_AUTH_ENDPOINT'],
    'validation_endpoint': os.environ['KOALA_OIDC_USERINFO_ENDPOINT'],
    'token_endpoint': os.environ['KOALA_OIDC_TOKEN_ENDPOINT'],
    'jwks_uri': os.environ['KOALA_OIDC_JWKS_URI'],
    'issuer': os.environ['KOALA_OIDC_ISSUER'],
    'scope': os.environ.get('KOALA_OIDC_SCOPES') or 'openid profile email',
    'body': 'Sign in with Koala',
    'enabled': True,
    'oidc_flow': 'oidc_code',
    'autologin': True,
}
if existing:
    existing.write(vals)
    provider = existing
else:
    provider = provider_model.create(vals)

admin = env.ref('base.user_admin').sudo()
owner_sub = os.environ['KOALA_OWNER_SUB']
owner_email = os.environ['KOALA_OWNER_EMAIL']
owner_name = os.environ.get('KOALA_OWNER_NAME') or owner_email
admin.write({
    'login': owner_email,
    'email': owner_email,
    'name': owner_name,
    'oauth_provider_id': provider.id,
    'oauth_uid': owner_sub,
    'active': True,
})
app_url = (os.environ.get('KOALA_APP_URL') or '').rstrip('/')
if app_url:
    params = env['ir.config_parameter'].sudo()
    params.set_str('web.base.url', app_url)
    params.set_bool('web.base.url.freeze', True)
env.cr.commit()
"""

child_env = dict(os.environ)
child_env['KOALA_OIDC_AUTH_ENDPOINT'] = auth_endpoint
child_env['KOALA_OIDC_TOKEN_ENDPOINT'] = token_endpoint
child_env['KOALA_OIDC_JWKS_URI'] = jwks_uri
child_env['KOALA_OIDC_USERINFO_ENDPOINT'] = userinfo_endpoint

subprocess.run(
    ['odoo', 'shell', '-d', db_name, *db_flags, '--no-http'],
    input=shell_code,
    text=True,
    env=child_env,
    check=True,
)
KOALA_ODOO_SETUP_PY
`;
