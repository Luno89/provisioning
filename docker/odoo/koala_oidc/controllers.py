import base64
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
            if not rec.scope:
                raise AccessDenied('The Koala sign-in provider has no scopes; Koala sets them when it sets up sign-in')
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
                'scope': rec.scope,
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
