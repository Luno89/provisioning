import { createHash } from 'node:crypto';
import { failureOf } from '@koala/engine-core/failures';
import { pythonReach, reportedError, type Reported } from './python-reach.js';

export const MODEL_DOWNLOADS = 'koala-models';
export const HUGGING_FACE = 'https://huggingface.co';
export const ALREADY_HERE = 'already on this machine';
const CACHE_MOUNT = '/cache';
export const HUGGING_FACE_NOT_REACHED = 'HuggingFaceNotReached';

export const DOWNLOAD_SCRIPT = `${pythonReach()}
import json, os, shutil, sys, urllib.parse, urllib.request
from pathlib import Path
endpoint = os.environ['HF_ENDPOINT'].rstrip('/')
repo = os.environ['REPO']
revision = os.environ.get('REVISION') or 'main'
folder = Path(os.environ['CACHE']) / os.environ['FOLDER']
done = Path(str(folder) + '.complete')
listing = Path(str(folder) + '.listing')
token = os.environ.get('HF_TOKEN')
headers = {'Authorization': 'Bearer ' + token} if token else {}
if done.exists() and (folder / 'config.json').exists():
    print('${ALREADY_HERE}', flush=True)
    sys.exit(0)
def fetched(url, use):
    try:
        with opener.open(urllib.request.Request(url, headers=headers)) as answer:
            return use(answer)
    except reach_failures as err:
        report(err, url)
        sys.exit(1)
listed = fetched(f"{endpoint}/api/models/{repo}/tree/{urllib.parse.quote(revision, safe='')}?recursive=true", json.load)
files = [entry for entry in listed if entry.get('type') == 'file']
if not files:
    sys.exit(f'no files found for {repo}@{revision}: check the model name and revision')
wanted = json.dumps(sorted([entry['path'], entry.get('size'), entry.get('oid')] for entry in files))
def reset():
    shutil.rmtree(folder, ignore_errors=True)
    done.unlink(missing_ok=True)
    folder.mkdir(parents=True)
    listing.write_text(wanted)
if not (listing.exists() and listing.read_text() == wanted and folder.is_dir()):
    reset()
total = sum(entry.get('size') or 0 for entry in files)
print(f'{len(files)} files, {total / 1e9:.1f} GB, into {folder}', flush=True)
def whole(path, size):
    return path.exists() and (size is None or path.stat().st_size == size)
for entry in files:
    target = folder / entry['path']
    size = entry.get('size')
    url = f"{endpoint}/{repo}/resolve/{revision}/{entry['path']}"
    if whole(target, size):
        print(f"kept {entry['path']}", flush=True)
        continue
    part = target.with_name(target.name + '.part')
    target.parent.mkdir(parents=True, exist_ok=True)
    out = open(part, 'wb')
    def copied(answer):
        got = 0
        while True:
            chunk = answer.read(1 << 20)
            if not chunk:
                return got
            out.write(chunk)
            got += len(chunk)
    got = fetched(url, copied)
    out.close()
    if size is not None and got != size:
        report_short(url, got, size)
        sys.exit(1)
    part.replace(target)
    print(f"fetched {entry['path']}", flush=True)
if not (folder / 'config.json').exists():
    sys.exit(f'config.json is missing after downloading {repo}@{revision}: the repository does not have the layout a model server reads')
done.touch()
print('complete', flush=True)
`;

const CHECK: Partial<Record<number, string>> = {
  401: 'check the token for a gated model',
  403: 'check the token for a gated model, and that its account accepted the model\'s terms',
  404: 'check the model name and its revision',
};

export interface JudgedDownload {
  final: boolean;
  why: string;
}

export function judgedDownload(model: string, reported: Reported): JudgedDownload {
  const failure = failureOf(reportedError(reported));
  if (failure.kind === 'temporary') return { final: false, why: `${model} could not be downloaded from ${reported.url} just now: ${failure.reason}; it is asked again` };
  const check = reported.status === undefined ? undefined : CHECK[reported.status];
  const said = reported.status === undefined ? `${model} could not be downloaded from ${reported.url}` : `Hugging Face answered ${reported.status} for ${reported.url}`;
  return { final: true, why: `${said}: ${failure.reason}${check ? `; ${check}` : ''}` };
}

export const modelJobName = (folder: string): string => `model-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`;

export interface ModelDownload {
  name: string;
  image: string;
  repo: string;
  revision?: string | undefined;
  folder: string;
  cacheHostPath: string;
  endpoint: string;
  tokenSecret?: string | undefined;
}

export function modelDownloadJob(job: ModelDownload): Record<string, unknown> {
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: { name: job.name, namespace: MODEL_DOWNLOADS, labels: { 'app.kubernetes.io/component': 'model-download' } },
    spec: {
      backoffLimit: 0,
      ttlSecondsAfterFinished: 600,
      template: {
        metadata: { labels: { 'app.kubernetes.io/component': 'model-download' } },
        spec: {
          automountServiceAccountToken: false,
          restartPolicy: 'Never',
          containers: [{
            name: 'download',
            image: job.image,
            command: ['python3', '-c', DOWNLOAD_SCRIPT],
            env: [
              { name: 'HF_ENDPOINT', value: job.endpoint },
              { name: 'REPO', value: job.repo },
              { name: 'REVISION', value: job.revision ?? '' },
              { name: 'FOLDER', value: job.folder },
              { name: 'CACHE', value: CACHE_MOUNT },
              ...(job.tokenSecret ? [{ name: 'HF_TOKEN', valueFrom: { secretKeyRef: { name: job.tokenSecret, key: 'HF_TOKEN' } } }] : []),
            ],
            securityContext: { runAsUser: 0 },
            volumeMounts: [{ name: 'cache', mountPath: CACHE_MOUNT }],
          }],
          volumes: [{ name: 'cache', hostPath: { path: job.cacheHostPath, type: 'DirectoryOrCreate' } }],
        },
      },
    },
  };
}
