import { CONNECT_MS } from '@koala/engine-core/http';

export const REPORTED = 'koala-reach-failed ';

export interface Reported {
  url: string;
  said: string;
  disk?: string;
  status?: number;
  retryAfter?: string;
  code?: string;
}

export const pythonReach = (connectMs: number = CONNECT_MS): string => `
import errno as _errno, http.client as _http, json as _json, socket as _socket, ssl as _ssl, urllib.error as _urlerror, urllib.parse as _parse, urllib.request as _request
CONNECT_LIMIT = ${connectMs / 1000}
class _ConnectLimited:
    def connect(self):
        self.timeout = CONNECT_LIMIT
        super().connect()
        self.sock.settimeout(None)
class _Http(_ConnectLimited, _http.HTTPConnection):
    pass
class _Https(_ConnectLimited, _http.HTTPSConnection):
    pass
class _HttpHandler(_request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_Http, req)
class _HttpsHandler(_request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_Https, req, context=self._context)
_DEFAULT_PORTS = {'http': 80, 'https': 443}
def _origin(url):
    parts = _parse.urlsplit(url)
    return parts.scheme, parts.hostname, parts.port or _DEFAULT_PORTS.get(parts.scheme)
def _keeps_auth(was, now):
    before, after = _origin(was), _origin(now)
    return before == after or (before[1] == after[1] and before[0::2] == ('http', 80) and after[0::2] == ('https', 443))
class _Redirects(_request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        follow = super().redirect_request(req, fp, code, msg, headers, newurl)
        if follow is not None and not _keeps_auth(req.full_url, newurl):
            follow.remove_header('Authorization')
        return follow
opener = _request.build_opener(_HttpHandler, _HttpsHandler, _Redirects)
reach_failures = (OSError, _http.HTTPException)
_NAMES = {getattr(_socket, name): name for name in dir(_socket) if name.startswith('EAI_')}
_AS_NODE_NAMES = {'EAI_NONAME': 'ENOTFOUND', 'EAI_NODATA': 'ENODATA'}
_CUT_OFF = (_http.RemoteDisconnected, _http.IncompleteRead, _ssl.SSLEOFError, _ssl.SSLZeroReturnError)
def failure_of(err, url):
    if isinstance(err, _urlerror.HTTPError):
        said = {'url': url, 'status': err.code, 'said': '%s %s' % (err.code, err.reason)}
        later = err.headers.get('Retry-After') if err.headers else None
        if later:
            said['retryAfter'] = later
        return said
    cause = err.reason if isinstance(err, _urlerror.URLError) and isinstance(err.reason, BaseException) else err
    code = None
    if isinstance(cause, _socket.gaierror):
        name = _NAMES.get(cause.errno)
        code = _AS_NODE_NAMES.get(name, name)
    elif isinstance(cause, _CUT_OFF):
        code = 'ECONNRESET'
    elif isinstance(cause, TimeoutError):
        code = 'ETIMEDOUT'
    elif isinstance(cause, _ssl.SSLError):
        code = None
    elif isinstance(cause, OSError) and cause.errno:
        code = _errno.errorcode.get(cause.errno)
    elif getattr(cause, 'sqlite_errorname', None):
        code = cause.sqlite_errorname
    elif 'database is locked' in str(cause):
        code = 'SQLITE_BUSY'
    said = {'url': url, 'said': str(cause) or type(cause).__name__}
    if code:
        said['code'] = code
    return said
def report(err, url):
    print('${REPORTED}' + _json.dumps(failure_of(err, url)), flush=True)
def report_said(url, said):
    print('${REPORTED}' + _json.dumps({'url': url, 'said': said}), flush=True)
def report_short(url, got, wanted):
    print('${REPORTED}' + _json.dumps({'url': url, 'said': 'the answer ended after %d of %d bytes' % (got, wanted), 'code': 'ECONNRESET'}), flush=True)
def report_disk(err, path, url):
    said = {'url': url, 'disk': str(path), 'said': str(err)}
    name = _errno.errorcode.get(err.errno or 0)
    if name:
        said['code'] = name
    print('${REPORTED}' + _json.dumps(said), flush=True)
`;

export function reportedIn(said: string): Reported | undefined {
  const line = said.split('\n').reverse().find((one) => one.startsWith(REPORTED));
  return line === undefined ? undefined : JSON.parse(line.slice(REPORTED.length)) as Reported;
}

export const reportedError = (reported: Reported): Error =>
  Object.assign(new Error(reported.said), {
    ...(reported.status !== undefined ? { status: reported.status } : {}),
    ...(reported.retryAfter !== undefined ? { retryAfter: reported.retryAfter } : {}),
    ...(reported.code !== undefined ? { code: reported.code } : {}),
  });
