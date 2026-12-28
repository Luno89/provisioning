import { describe, expect, it } from 'vitest';
import { chartHostNotAnswered, chartHostUnanswered, clusterNotAnswered, clusterUnanswered, failureOf, grpcConnectionClosed, ignore, retryAfterMs, retryAfterMsOf, stillDown, tokenAlreadyGone } from './failures.js';
import { refusedForNow } from './socket-again.js';

describe('a service that listens on a socket file', () => {
  it('is not answering yet, rather than gone for good, while the file it will listen on is not there', () => {
    const socket = '/run/caddy-admin/admin.sock';
    const err = Object.assign(new Error(`connect ENOENT ${socket}`), { errno: -2, code: 'ENOENT', syscall: 'connect', address: socket });
    expect(failureOf(err)).toEqual({ kind: 'temporary', reason: `nothing listens on ${socket} yet (ENOENT)` });
    expect(failureOf(new Error('asking failed', { cause: err }))).toEqual({ kind: 'temporary', reason: `nothing listens on ${socket} yet (ENOENT)` });
  });

  it('keeps a missing file that was never a connection final', () => {
    expect(failureOf(Object.assign(new Error('no such file'), { code: 'ENOENT', syscall: 'open', path: '/nope' })).kind).toBe('final');
  });
});

describe('a cluster command that kubectl could not carry out', () => {
  const kubectlSaid = (stderr: string) => Object.assign(new Error(stderr), { name: 'ClusterCommandFailed', result: { code: 1, stdout: '', stderr } });

  it('is not answering yet while its API server refuses or cannot be reached', () => {
    const refused = 'The connection to the server 127.0.0.1:6443 was refused - did you specify the right host or port?';
    expect(failureOf(kubectlSaid(refused))).toEqual({ kind: 'temporary', reason: `the cluster cannot be reached: ${refused}` });
    const unreachable = 'Unable to connect to the server: dial tcp 10.0.0.4:6443: connect: connection refused';
    expect(failureOf(kubectlSaid(unreachable))).toEqual({ kind: 'temporary', reason: `the cluster cannot be reached: ${unreachable}` });
    expect(failureOf(Object.assign(new Error('Command failed: kubectl (exit 1)'), { stderr: `${unreachable}\n` })).kind).toBe('temporary');
  });

  it('is not answering yet while its API server is too slow to finish a handshake or drops the connection', () => {
    const slow = 'Unable to connect to the server: net/http: TLS handshake timeout';
    expect(failureOf(kubectlSaid(slow))).toEqual({ kind: 'temporary', reason: `the cluster cannot be reached: ${slow}` });
    const timedOut = 'error: Get "https://10.43.0.1:443/api/v1/pods": dial tcp 10.43.0.1:443: i/o timeout';
    expect(failureOf(kubectlSaid(timedOut))).toEqual({ kind: 'temporary', reason: `the cluster cannot be reached: ${timedOut}` });
    expect(failureOf(kubectlSaid('error: unexpected EOF')).kind).toBe('temporary');
  });

  it('is final when what it names is not there or it may not ask', () => {
    const gone = 'Error from server (NotFound): namespaces "app-1" not found';
    expect(failureOf(kubectlSaid(gone))).toEqual({ kind: 'final', reason: gone });
    const forbidden = 'Error from server (Forbidden): jobs.batch is forbidden: User "koala" cannot list resource "jobs"';
    expect(failureOf(kubectlSaid(forbidden))).toEqual({ kind: 'final', reason: forbidden });
  });
});

describe('what a cluster\'s client said when its API did not answer', () => {
  it('is the line that says so, among whatever else it printed', () => {
    expect(clusterUnanswered('Initializing the backend...\nError: Failed to load state: Get "https://10.43.0.1:443/api/v1/namespaces/koala/secrets": net/http: TLS handshake timeout\n', 'another-program'))
      .toBe('Error: Failed to load state: Get "https://10.43.0.1:443/api/v1/namespaces/koala/secrets": net/http: TLS handshake timeout');
    expect(clusterUnanswered('The connection to the server 127.0.0.1:6443 was refused - did you specify the right host or port?', 'cluster-command')).toBe('The connection to the server 127.0.0.1:6443 was refused - did you specify the right host or port?');
  });

  it('is nothing when the API answered and refused or the request was wrong', () => {
    expect(clusterUnanswered('Error from server (Forbidden): secrets is forbidden', 'cluster-command')).toBeUndefined();
    expect(clusterUnanswered('Error: Unsupported argument\nAn argument named "replicas" is not expected here.', 'another-program')).toBeUndefined();
  });
});

describe('a chart Helm could not download', () => {
  const REPO = 'https://prometheus-community.github.io/helm-charts';
  const unreached = (why: string) => `Error: could not download chart: looks like "${REPO}" is not a valid chart repository or cannot be reached: ${why}`;
  const helmSaid = (stderr: string) => Object.assign(new Error(stderr), { name: 'ClusterCommandFailed', result: { code: 1, stdout: '', stderr } });
  const notNow = [
    `Get "${REPO}/index.yaml": dial tcp: lookup prometheus-community.github.io on 192.0.2.53:53: no such host`,
    `Get "${REPO}/index.yaml": dial tcp: lookup prometheus-community.github.io on 127.0.0.53:53: server misbehaving`,
    `Get "${REPO}/index.yaml": dial tcp 192.0.2.1:443: connect: network is unreachable`,
    `Get "${REPO}/index.yaml": dial tcp 192.0.2.1:443: connect: no route to host`,
    `Get "${REPO}/index.yaml": dial tcp 192.0.2.1:443: connect: connection refused`,
    `Get "${REPO}/index.yaml": net/http: TLS handshake timeout`,
    `failed to fetch ${REPO}/index.yaml : 503 Service Unavailable`,
    `failed to fetch ${REPO}/index.yaml : 429 Too Many Requests`,
  ];

  it('is waited for while its host cannot be reached or refuses only for now, and is never blamed on the cluster', () => {
    for (const why of notNow) {
      const line = unreached(why);
      expect(chartHostUnanswered(`Initializing the backend...\n│ ${line}\n`), why).toBe(`│ ${line}`);
      expect(clusterUnanswered(line, 'another-program'), why).toBeUndefined();
      expect(clusterNotAnswered(helmSaid(line)), why).toBeUndefined();
      expect(failureOf(helmSaid(line)), why).toEqual({ kind: 'temporary', reason: `a chart could not be downloaded: ${line}` });
    }
  });

  it('is waited for when the repository answered and the chart\'s own file could not be fetched', () => {
    const line = 'Error: could not download chart: Get "https://github.com/prometheus-community/helm-charts/releases/download/x/x.tgz": dial tcp: lookup github.com: no such host';
    expect(chartHostUnanswered(line)).toBe(line);
  });

  it('is final when its host answered that it has no such chart, or with something that is no repository', () => {
    for (const line of [
      unreached(`failed to fetch ${REPO}/index.yaml : 404 Not Found`),
      unreached('error unmarshaling JSON: while decoding JSON: json: cannot unmarshal string into Go value of type repo.IndexFile'),
      `Error: could not download chart: chart "prometheus-blackbox-exporter" version "999.0.0" not found in ${REPO} repository`,
    ]) {
      expect(chartHostUnanswered(line), line).toBeUndefined();
      expect(failureOf(helmSaid(line)).kind, line).toBe('final');
    }
  });

  it('is found behind another failure by the line that said so', () => {
    const line = unreached(notNow[0]!);
    const terraform = Object.assign(new Error('terraform deploy ended with 1'), { stdout: `│ ${line}\n`, stderr: '' });
    expect(chartHostNotAnswered(Object.assign(stillDown('a chart could not be downloaded'), { cause: terraform }))).toBe(`│ ${line}`);
    expect(chartHostNotAnswered(new Error('something else'))).toBeUndefined();
  });
});

describe('a failure because the cluster did not answer', () => {
  const unanswered = 'Error: Failed to load state: Get "https://10.43.0.1:443/api/v1/namespaces/koala/secrets": net/http: TLS handshake timeout';

  it('names the line that said so, whether kubectl said it or the failure it was found in is behind another', () => {
    const kubectl = Object.assign(new Error('kubectl failed'), { name: 'ClusterCommandFailed', result: { code: 1, stdout: '', stderr: 'error: unexpected EOF\n' } });
    expect(clusterNotAnswered(kubectl)).toBe('error: unexpected EOF');
    const terraform = Object.assign(new Error('terraform deploy ended with 1'), { stdout: '', stderr: `Initializing the backend...\n${unanswered}\n` });
    expect(clusterNotAnswered(Object.assign(stillDown(`the cluster did not answer Terraform for platform-egress: ${unanswered}`), { cause: terraform }))).toBe(unanswered);
  });

  it('is nothing for a failure the cluster answered, or one that is not the cluster\'s', () => {
    expect(clusterNotAnswered(Object.assign(new Error('kubectl failed'), { name: 'ClusterCommandFailed', result: { code: 1, stdout: '', stderr: 'Error from server (Forbidden): secrets is forbidden' } }))).toBeUndefined();
    expect(clusterNotAnswered(stillDown('root is not answering'))).toBeUndefined();
    expect(clusterNotAnswered(Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }))).toBeUndefined();
  });
});

describe('a fetch that never got an answer', () => {
  it('is not answering yet when the network failed it, however fetch words it', () => {
    expect(failureOf(new TypeError('Failed to fetch'))).toEqual({ kind: 'temporary', reason: 'the connection to it failed (Failed to fetch)' });
    expect(failureOf(new TypeError('fetch failed'))).toEqual({ kind: 'temporary', reason: 'the connection to it failed (fetch failed)' });
  });

  it('is not answering yet when a browser\'s request got no answer at all, as axios words it', () => {
    expect(failureOf(Object.assign(new Error('Network Error'), { name: 'AxiosError', code: 'ERR_NETWORK' }))).toEqual({ kind: 'temporary', reason: 'the connection to it failed (ERR_NETWORK)' });
  });

  it('is not answering yet when Temporal\'s own client says its connection timed out, which it words only in text', () => {
    const timedOut = new Error('Namespace default was not found or otherwise could not be described: Status { code: Cancelled, message: "Timeout expired", source: Some(tonic::transport::Error(Transport, TimeoutExpired(())) }');
    expect(failureOf(timedOut).kind).toBe('temporary');
  });

  it('is final when the name it asked for does not resolve', () => {
    expect(failureOf(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })).kind).toBe('final');
  });

  it('is final, saying why, when it refused the certificate it was answered with', () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) });
    expect(failureOf(refused)).toEqual({ kind: 'final', reason: 'fetch failed: self-signed certificate in certificate chain' });
  });
});

describe('how long a busy service asked to be left alone', () => {
  it('is its Retry-After in seconds', () => {
    expect(retryAfterMs('7', Date.parse('2026-12-19T10:00:00Z'))).toBe(7_000);
    expect(retryAfterMs(' 0 ', Date.parse('2026-12-19T10:00:00Z'))).toBe(0);
  });

  it('is the time left until its Retry-After date, and nothing once that date has passed', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');
    expect(retryAfterMs('Sat, 19 Dec 2026 10:00:30 GMT', now)).toBe(30_000);
    expect(retryAfterMs('Sat, 19 Dec 2026 09:59:00 GMT', now)).toBe(0);
  });

  it('is unknown when it gave none, or gave words that are neither', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');
    expect(retryAfterMs(undefined, now)).toBeUndefined();
    expect(retryAfterMs(null, now)).toBeUndefined();
    expect(retryAfterMs('soon', now)).toBeUndefined();
  });

  it('is read from a failure that carries its answer\'s headers', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');
    expect(retryAfterMsOf({ response: { status: 429, headers: { 'retry-after': '12' } } }, now)).toBe(12_000);
    expect(retryAfterMsOf(new Error('busy'), now)).toBeUndefined();
  });
});

describe('an answer an OpenID client could not read as one', () => {
  const unreadable = (status: number) => Object.assign(new Error('unexpected HTTP response status code', { cause: new Response('', { status }) }), { name: 'ClientError', code: 'OAUTH_RESPONSE_IS_NOT_CONFORM' });

  it('is not answering yet when the server or the proxy in front of it answered a server error', () => {
    expect(failureOf(unreadable(502))).toEqual({ kind: 'temporary', reason: 'it answered 502' });
    expect(failureOf(unreadable(503))).toEqual({ kind: 'temporary', reason: 'it answered 503' });
  });

  it('is final when the answer refused the request', () => {
    expect(failureOf(unreadable(403))).toEqual({ kind: 'final', reason: 'it refused the request (403)' });
  });

  it('is still down when the client wrapped a dependency that is still down, saying why in the dependency\'s words', () => {
    const wrapped = Object.assign(new Error('something went wrong', { cause: stillDown('root\'s name root.test does not resolve here yet (ENOTFOUND)') }), { name: 'ClientError' });
    expect(failureOf(wrapped)).toEqual({ kind: 'temporary', reason: 'root\'s name root.test does not resolve here yet (ENOTFOUND)' });
  });
});

describe('a socket its server refused at its door', () => {
  it('is not answering yet when the server said it refuses only for now', () => {
    expect(failureOf(refusedForNow('Koala could not look up this machine just now'))).toEqual({ kind: 'temporary', reason: 'it refused only for now: Koala could not look up this machine just now' });
  });

  it('is final when the server refused it with no word of asking again', () => {
    expect(failureOf(Object.assign(new Error('Unauthorized'), { data: { tryAgain: false } })).kind).toBe('final');
    expect(failureOf(new Error('Unauthorized')).kind).toBe('final');
  });
});

describe('a token asked to be revoked', () => {
  it('is already revoked when what holds it says it is gone or not a token it knows', () => {
    expect(tokenAlreadyGone(Object.assign(new Error('not found'), { status: 404 }))).toBe(true);
    expect(tokenAlreadyGone(Object.assign(new Error('server responded with an error in the response body'), { name: 'ResponseBodyError', status: 400, error: 'invalid_token' }))).toBe(true);
    expect(tokenAlreadyGone(Object.assign(new Error('server responded with an error in the response body'), { name: 'ResponseBodyError', status: 400, error: 'invalid_grant' }))).toBe(true);
  });

  it('is not revoked when the one asking was refused or could not ask', () => {
    expect(tokenAlreadyGone(Object.assign(new Error('server responded with an error in the response body'), { name: 'ResponseBodyError', status: 401, error: 'invalid_client' }))).toBe(false);
    expect(tokenAlreadyGone(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))).toBe(false);
  });
});

describe('a final failure whose words are in its cause', () => {
  it('names every message down the cause chain, as the Temporal SDK wraps the server\'s answer', () => {
    const grpc = Object.assign(new Error('5 NOT_FOUND: namespace koala not found'), { code: 5 });
    const wrapped = Object.assign(new Error('Failed to start Workflow', { cause: grpc }), { name: 'ServiceError' });
    expect(failureOf(wrapped)).toEqual({ kind: 'final', reason: 'Failed to start Workflow: 5 NOT_FOUND: namespace koala not found' });
  });

  it('names a cause only once when the message already carries it, and stops at a cause that loops', () => {
    const inner = new Error('disk full');
    expect(failureOf(new Error('writing failed: disk full', { cause: inner })).reason).toBe('writing failed: disk full');
    const looped = new Error('outer');
    const middle = new Error('middle', { cause: looped });
    Object.assign(looped, { cause: middle });
    expect(failureOf(looped).reason).toBe('outer: middle');
  });
});

describe('ignoring a failure', () => {
  it('lets a failure go only when it says why', async () => {
    expect(await Promise.reject(new Error('gone already')).catch(ignore('the temp file may already be removed'))).toBeUndefined();
    expect(() => ignore('  ')).toThrow('say why the failure does not matter');
  });
});

describe('a gRPC connection the server retired while a wait was open', () => {
  const grpcError = (code: number, details: string) => Object.assign(new Error(`${code} ${details}`), { code, details });
  const wrapped = (cause: Error) => Object.assign(new Error('Failed to get Workflow execution history'), { name: 'ServiceError', cause });

  it('recognizes a dropped connection or GOAWAY stream refusal, direct or wrapped by the Temporal client', () => {
    expect(grpcConnectionClosed(grpcError(14, 'Connection dropped'))).toBe(true);
    expect(grpcConnectionClosed(wrapped(grpcError(14, 'Connection dropped')))).toBe(true);
    expect(grpcConnectionClosed(grpcError(14, 'Stream refused by server'))).toBe(true);
    expect(grpcConnectionClosed(wrapped(grpcError(14, 'Stream refused by server')))).toBe(true);
  });

  it('keeps real outages, local cancellations, deadlines and workflow failures out of it', () => {
    expect(grpcConnectionClosed(wrapped(grpcError(14, 'No connection established. Last error: Error: connect ECONNREFUSED 127.0.0.1:7233')))).toBe(false);
    expect(grpcConnectionClosed(wrapped(grpcError(14, 'Name resolution failed for target dns:temporal:7233')))).toBe(false);
    expect(grpcConnectionClosed(wrapped(grpcError(14, 'Channel closed before call started')))).toBe(false);
    expect(grpcConnectionClosed(Object.assign(new Error('14 UNAVAILABLE: connection refused'), { code: 14 }))).toBe(false);
    expect(grpcConnectionClosed(wrapped(grpcError(1, 'Cancelled on client')))).toBe(false);
    expect(grpcConnectionClosed(wrapped(grpcError(4, 'Deadline exceeded')))).toBe(false);
    expect(grpcConnectionClosed(Object.assign(new Error('Workflow execution failed'), { name: 'WorkflowFailedError' }))).toBe(false);
    expect(grpcConnectionClosed(null)).toBe(false);
  });
});
