import { signInSummaryOf } from './sign-in-spec.js';

export type AppSsoMode = 'trusted-header' | 'oidc' | 'edge-only' | 'app-own' | 'none';

export interface AppSsoDescriptor {
  mode: AppSsoMode;
  label: string;
  description: string;
  automatic: boolean;
}

export const KOALA_EDGE_AUTH_SECRET_NAME = 'koala-edge-auth';
export const KOALA_EDGE_AUTH_TOKEN_KEY = 'KOALA_EDGE_TOKEN';

export function appSsoOf(appType: string | undefined): AppSsoDescriptor {
  return signInSummaryOf(appType);
}

export const KOALA_EDGE_AUTH_MANIFEST = `{
    'name': 'Koala Edge Authentication',
    'version': '1.0.0',
    'category': 'Authentication',
    'summary': 'Authenticate users automatically from verified Koala edge identity headers',
    'depends': ['base', 'web'],
    'auto_install': True,
    'installable': True,
    'post_load': 'install_edge_auth_hook',
    'license': 'LGPL-3',
}
`;

export const KOALA_EDGE_AUTH_INIT = `from .edge_auth import install_edge_auth_hook
`;

export const KOALA_EDGE_AUTH_PY = `import hmac
import logging
import os

from odoo import SUPERUSER_ID, api
from odoo.http import request

_logger = logging.getLogger(__name__)
_PATCHED = False


def _header(name):
    if not request or not getattr(request, 'httprequest', None):
        return ''
    return (request.httprequest.headers.get(name) or '').strip()


def _valid_edge_token():
    expected = (os.environ.get('KOALA_EDGE_TOKEN') or '').strip()
    if not expected:
        return False
    provided = _header('X-Koala-Edge-Token')
    if not provided:
        return False
    return hmac.compare_digest(provided, expected)


def _grant_admin_groups(env, user):
    admin = env.ref('base.user_admin', raise_if_not_found=False)
    if not admin:
        return
    if 'group_ids' in user._fields:
        user.write({'group_ids': [(6, 0, admin.group_ids.ids)]})
    elif 'groups_id' in user._fields:
        user.write({'groups_id': [(6, 0, admin.groups_id.ids)]})


def _ensure_edge_user(env, email, name, roles):
    users = env['res.users']
    user = users.search([('login', '=ilike', email)], limit=1)
    if not user:
        user = users.search([('email', '=ilike', email)], limit=1)
    if user:
        return user
    display_name = name or email.split('@')[0] or email
    vals = {
        'name': display_name,
        'login': email,
        'email': email,
        'active': True,
    }
    user = users.create(vals)
    if 'instance-owner' in roles or 'operator' in roles:
        _grant_admin_groups(env, user)
    return user


def _apply_edge_auth():
    if not request or not getattr(request, 'httprequest', None):
        return
    if request.httprequest.path == '/web/health':
        return
    if not getattr(request, 'db', None):
        return
    if not _valid_edge_token():
        if request.session.get('koala_edge_auth'):
            request.session.logout(keep_db=True)
        return
    email = _header('X-Koala-Email').lower()
    if not email:
        return
    if request.session.uid and request.session.get('koala_edge_email') == email:
        return
    name = _header('X-Koala-Name')
    roles = {part.strip() for part in _header('X-Koala-Roles').split(',') if part.strip()}
    try:
        if getattr(request, 'env', None):
            env = request.env(user=SUPERUSER_ID)
            user = _ensure_edge_user(env, email, name, roles)
            user_id = user.id
            user_login = user.login
            token = user._compute_session_token(request.session.sid)
            env.cr.commit()
        else:
            with request.registry.cursor() as cr:
                env = api.Environment(cr, SUPERUSER_ID, {})
                user = _ensure_edge_user(env, email, name, roles)
                user_id = user.id
                user_login = user.login
                token = user._compute_session_token(request.session.sid)
                cr.commit()
        request.session.uid = user_id
        request.session.login = user_login
        request.session.session_token = token
        request.session['koala_edge_auth'] = True
        request.session['koala_edge_email'] = email
        if hasattr(request, 'update_env') and getattr(request, 'env', None):
            request.update_env(user=user_id)
    except Exception:
        _logger.exception('koala_edge_auth failed to sign in %s', email)


def install_edge_auth_hook():
    global _PATCHED
    if _PATCHED:
        return
    from odoo.addons.base.models.ir_http import IrHttp

    orig_authenticate = IrHttp._authenticate

    @classmethod
    def _koala_authenticate(cls, endpoint):
        _apply_edge_auth()
        return orig_authenticate.__func__(cls, endpoint)

    IrHttp._authenticate = _koala_authenticate
    _PATCHED = True
    _logger.info('koala_edge_auth hook installed')
`;

export const KOALA_EDGE_AUTH_FILES: Record<string, string> = {
  '__manifest__.py': KOALA_EDGE_AUTH_MANIFEST,
  '__init__.py': KOALA_EDGE_AUTH_INIT,
  'edge_auth.py': KOALA_EDGE_AUTH_PY,
};

export function koalaEdgeAuthSecretManifest(namespace: string, token: string): string {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: KOALA_EDGE_AUTH_SECRET_NAME, namespace },
    type: 'Opaque',
    stringData: { [KOALA_EDGE_AUTH_TOKEN_KEY]: token },
  });
}
