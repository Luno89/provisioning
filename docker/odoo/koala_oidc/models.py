import base64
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

CONNECT_SECONDS = 10

ROLE_CLAIM = 'koala_role'
ADMIN_GROUPS = ('base.group_system', 'base.group_erp_manager')
ROLE_GROUPS = {'admin': ADMIN_GROUPS, 'user': ()}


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

    jwks_resp = requests.get(jwks_uri, timeout=(CONNECT_SECONDS, None))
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

    def _koala_account(self, provider, validation, role):
        users = self.sudo().with_context(active_test=False)
        user = users.search([('oauth_uid', '=', validation['user_id']), ('oauth_provider_id', '=', provider.id)], limit=1)
        if not user:
            user = users.with_context(no_reset_password=True).create({
                'name': validation['name'],
                'login': validation['email'],
                'email': validation['email'],
                'oauth_provider_id': provider.id,
                'oauth_uid': validation['user_id'],
                'group_ids': [(4, self.env.ref('base.group_user').id)],
            })
        wanted = ROLE_GROUPS[role]
        changes = [(4, self.env.ref('base.group_user').id)]
        changes += [(4, self.env.ref(xmlid).id) for xmlid in wanted]
        changes += [(3, self.env.ref(xmlid).id) for xmlid in ADMIN_GROUPS if xmlid not in wanted]
        user.write({'active': True, 'group_ids': changes})
        return user

    @api.model
    def auth_oauth(self, provider, params):
        oauth_provider = self.env['auth.oauth.provider'].sudo().browse(provider)
        if oauth_provider.oidc_flow != 'oidc_code':
            return super().auth_oauth(provider, params)

        code = params.get('code')
        if not code:
            raise AccessDenied('Missing authorization code')

        client_secret = os.environ.get('KOALA_OIDC_CLIENT_SECRET', '').strip()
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
            timeout=(CONNECT_SECONDS, None),
        )
        if not token_resp.ok:
            _logger.warning('Koala OIDC token exchange failed (%s)', token_resp.status_code)
            raise AccessDenied('OIDC token exchange failed')

        token_body = token_resp.json()
        id_token = token_body.get('id_token')
        access_token = token_body.get('access_token')
        if not id_token or not access_token:
            raise AccessDenied('OIDC token response missing its id_token or access_token')

        claims = _verify_rs256_jwt(
            id_token,
            oauth_provider.jwks_uri,
            oauth_provider.issuer,
            oauth_provider.client_id,
            expected_nonce,
        )
        role = claims.get(ROLE_CLAIM)
        if role not in ROLE_GROUPS:
            raise AccessDenied('Koala named no role for you in this app')
        if not claims.get('email'):
            raise AccessDenied('Koala named no email for you')
        validation = {
            'user_id': claims['sub'],
            'sub': claims['sub'],
            'email': claims['email'],
            'name': claims.get('name') or claims['email'],
        }
        self._koala_account(oauth_provider, validation, role)
        signin_params = dict(params)
        signin_params['access_token'] = access_token
        login = self._auth_oauth_signin(provider, validation, signin_params)
        if not login:
            raise AccessDenied('OIDC user not linked')
        return (self.env.cr.dbname, login, access_token)
