import { stillDown } from '@koala/engine-core/failures';
import { pythonReach, reportedError, reportedIn } from '../lib/python-reach.js';

const DEPLOYMENT = 'open-webui';
const CONTAINER = 'open-webui';
const POD_WENT_AWAY = /container not found|pods? "[^"]+" not found|cannot exec into a container in a completed pod|is terminating|command terminated with exit code 137/i;

interface ListedPod {
  metadata?: { name?: string; creationTimestamp?: string; deletionTimestamp?: string };
  status?: { conditions?: { type?: string; status?: string }[] };
}

export function readyPodOf(pods: readonly ListedPod[]): string | undefined {
  const ready = pods.filter((pod) => !pod.metadata?.deletionTimestamp && pod.status?.conditions?.some((condition) => condition.type === 'Ready' && condition.status === 'True'));
  const newest = ready.sort((a, b) => (b.metadata?.creationTimestamp ?? '').localeCompare(a.metadata?.creationTimestamp ?? ''))[0];
  return newest?.metadata?.name;
}

async function readyPod(kubectl: (args: string[]) => Promise<string>, namespace: string): Promise<string> {
  const deployment = JSON.parse(await kubectl(['get', 'deployment', DEPLOYMENT, '-n', namespace, '-o', 'json'])) as { spec?: { selector?: { matchLabels?: Record<string, string> } } };
  const selector = Object.entries(deployment.spec?.selector?.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`).join(',');
  const listed = JSON.parse(await kubectl(['get', 'pods', '-n', namespace, '-l', selector, '-o', 'json'])) as { items?: ListedPod[] };
  const pod = readyPodOf(listed.items ?? []);
  if (!pod) throw stillDown(`Open WebUI in ${namespace} has no Ready pod that is not shutting down yet`);
  return pod;
}

export interface OpenWebUiWebSearchPatch {
  enableWebSearch?: boolean;
  webSearchEngine?: string;
  webSearchApiKey?: string;
}

const API_KEY_FIELD: Record<string, string> = {
  tavily: 'TAVILY_API_KEY',
  brave: 'BRAVE_SEARCH_API_KEY',
  serper: 'SERPER_API_KEY',
  bing: 'BING_SEARCH_V7_SUBSCRIPTION_KEY',
};

export async function pushOpenWebUiWebSearchConfig(
  kubectl: (args: string[]) => Promise<string>,
  namespace: string,
  patch: OpenWebUiWebSearchPatch,
): Promise<void> {
  if (patch.enableWebSearch === undefined && patch.webSearchEngine === undefined && patch.webSearchApiKey === undefined) {
    return;
  }

  const apiKeyField = patch.webSearchEngine ? API_KEY_FIELD[patch.webSearchEngine] : undefined;
  const overlayLines = [
    patch.enableWebSearch !== undefined ? `web['ENABLE_WEB_SEARCH'] = ${patch.enableWebSearch ? 'True' : 'False'}` : '',
    patch.webSearchEngine !== undefined ? `web['WEB_SEARCH_ENGINE'] = ${JSON.stringify(patch.webSearchEngine)}` : '',
    apiKeyField && patch.webSearchApiKey ? `web[${JSON.stringify(apiKeyField)}] = ${JSON.stringify(patch.webSearchApiKey)}` : '',
  ].filter(Boolean).join('\n    ');

  const script = `${pythonReach()}
import sqlite3, jwt, uuid, json, urllib.request, sys
from datetime import datetime, timezone

with open('/app/backend/.webui_secret_key') as f:
    secret = f.read().strip()
database = '/app/backend/data/webui.db'
try:
    conn = sqlite3.connect(database)
    row = conn.execute("SELECT id FROM user WHERE role='admin' ORDER BY created_at LIMIT 1").fetchone()
except sqlite3.Error as err:
    report(err, 'sqlite://' + database)
    sys.exit(0)
if row is None:
    print('SKIP: no admin user yet - fresh deployment, env vars will seed it on first boot')
    sys.exit(0)
uid = row[0]
payload = {'id': uid, 'jti': str(uuid.uuid4()), 'iat': datetime.now(timezone.utc)}
token = jwt.encode(payload, secret, algorithm='HS256')
headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}
url = 'http://localhost:8080/api/v1/retrieval/config'
try:
    with opener.open(urllib.request.Request(url, headers=headers)) as answer:
        current = json.loads(answer.read())
    web = current['web']
    ${overlayLines}
    url = 'http://localhost:8080/api/v1/retrieval/config/update'
    body = json.dumps({'web': web}).encode()
    with opener.open(urllib.request.Request(url, data=body, headers=headers, method='POST')) as answer:
        answer.read()
except reach_failures as err:
    report(err, url)
    sys.exit(0)
print('OK: pushed web search config via Open WebUI admin API')
`.trim();

  const pod = await readyPod(kubectl, namespace);
  const output = await kubectl(['exec', '-n', namespace, pod, '-c', CONTAINER, '--', 'python3', '-c', script]).catch((err: unknown) => {
    const said = err instanceof Error ? err.message : String(err);
    if (POD_WENT_AWAY.test(said)) throw stillDown(`the pod ${pod} of Open WebUI in ${namespace} went away while it was asked: ${said}`);
    throw err;
  });
  const reported = reportedIn(output);
  if (reported) throw reportedError({ ...reported, said: `Open WebUI's web search settings could not be pushed to ${reported.url}: ${reported.said}` });
  console.log(`[openwebui-admin] ${String(output).trim()}`);
}
