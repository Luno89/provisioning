import glob
import logging
import os

import jwt
import requests

from odoo import api, fields, models
from odoo.exceptions import AccessDenied
from odoo.http.session import session_store

_logger = logging.getLogger(__name__)

CONNECT_SECONDS = 10
CLOCK_SKEW_SECONDS = 60

ROLE_CLAIM = 'koala_role'
ADMIN_GROUPS = ('base.group_system', 'base.group_erp_manager')
ROLE_GROUPS = {'admin': ADMIN_GROUPS, 'user': ()}


def _verify_id_token(token, jwks_uri, expected_issuer, expected_aud, expected_nonce):
    jwks_resp = requests.get(jwks_uri, timeout=(CONNECT_SECONDS, None))
    jwks_resp.raise_for_status()
    try:
        kid = jwt.get_unverified_header(token).get('kid')
        keys = [key for key in jwt.PyJWKSet.from_dict(jwks_resp.json()).keys if key.key_type == 'RSA' and (not kid or key.key_id == kid)]
    except jwt.PyJWTError as err:
        raise AccessDenied('Koala\'s id_token or signing keys could not be read: %s' % err)
    if not keys:
        raise AccessDenied('No matching signing key in JWKS')
    refusals = []
    for key in keys:
        try:
            payload = jwt.decode(
                token,
                key,
                algorithms=['RS256'],
                audience=expected_aud,
                issuer=expected_issuer,
                leeway=CLOCK_SKEW_SECONDS,
                options={'require': ['exp', 'iat', 'iss', 'aud', 'sub']},
            )
        except jwt.InvalidSignatureError as err:
            refusals.append(str(err))
            continue
        except jwt.PyJWTError as err:
            raise AccessDenied('Koala\'s id_token was refused: %s' % err)
        if expected_nonce and payload.get('nonce') != expected_nonce:
            raise AccessDenied('OIDC nonce mismatch')
        return payload
    raise AccessDenied('Koala\'s id_token was refused: %s' % '; '.join(refusals))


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
    def _koala_accounts_of(self, subject):
        providers = self.env['auth.oauth.provider'].sudo().search([('oidc_flow', '=', 'oidc_code')])
        return self.sudo().with_context(active_test=False).search([('oauth_uid', '=', subject), ('oauth_provider_id', 'in', providers.ids)])

    @api.model
    def _koala_end_sessions(self, subject):
        users = self._koala_accounts_of(subject)
        store = session_store()
        ended = 0
        for path in glob.glob(os.path.join(store.path, '*', '*')):
            sid = os.path.basename(path)
            if not store.is_valid_session_id(sid):
                continue
            session = store.get(sid, keep_sid=True)
            if session.get('db') == self.env.cr.dbname and session.get('uid') in users.ids:
                store.delete(session)
                ended += 1
        return users, ended

    @api.model
    def _koala_disable(self, subject):
        users = self._koala_accounts_of(subject)
        users.write({'active': False})
        return users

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

        claims = _verify_id_token(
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
