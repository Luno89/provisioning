import { createHash } from 'node:crypto';
import type { CacheOwner } from '@koala/engine-core';
import { failureOf } from '@koala/engine-core/failures';
import { pythonReach, reportedError, type Reported } from './python-reach.js';

export const MODEL_DOWNLOADS = 'koala-models';
export const HUGGING_FACE = 'https://huggingface.co';
export const ALREADY_HERE = 'already on this machine';
const CACHE_MOUNT = '/cache';
export const HUGGING_FACE_NOT_REACHED = 'HuggingFaceNotReached';
export const DOWNLOAD_PROGRESS = 'koala-download-progress';

export const DOWNLOAD_SCRIPT = `${pythonReach()}
import builtins, json, os, shutil, sys, threading, time, urllib.parse, urllib.request
from pathlib import Path
told = threading.Lock()
def print(*said, **how):
    with told:
        builtins.print(*said, **how)
os.umask(0o022)
endpoint = os.environ['HF_ENDPOINT'].rstrip('/')
repo = os.environ['REPO']
revision = os.environ.get('REVISION') or 'main'
wanted_file = os.environ.get('FILE') or None
needed = wanted_file or 'config.json'
cache_root = Path(os.environ['CACHE'])
folder = cache_root / os.environ['FOLDER']
done = Path(str(folder) + '.complete')
listing = Path(str(folder) + '.listing')
token = os.environ.get('HF_TOKEN')
headers = {'Authorization': 'Bearer ' + token} if token else {}
raw_uid = os.environ.get('CACHE_UID')
raw_gid = os.environ.get('CACHE_GID')
if (raw_uid is None) != (raw_gid is None):
    sys.exit('CACHE_UID and CACHE_GID must both be set when changing model cache ownership')
try:
    owner = (int(raw_uid), int(raw_gid)) if raw_uid is not None else None
except ValueError:
    sys.exit('CACHE_UID and CACHE_GID must be non-negative integers')
if owner is not None and (owner[0] < 0 or owner[1] < 0):
    sys.exit('CACHE_UID and CACHE_GID must be non-negative integers')
def on_disk(path, act, url=''):
    try:
        return act()
    except OSError as err:
        report_disk(err, path, url)
        sys.exit(1)
def give_to_owner(path):
    if owner is None:
        return
    st = on_disk(path, lambda: os.lstat(path), '')
    if st.st_uid != owner[0] or st.st_gid != owner[1]:
        on_disk(path, lambda: os.lchown(path, owner[0], owner[1]), '')
def own_parents(path):
    if owner is None:
        return
    at = path
    while at != folder and folder in at.parents:
        give_to_owner(at)
        at = at.parent
    give_to_owner(folder)
def own_tree():
    if owner is None:
        return
    give_to_owner(cache_root)
    if listing.exists() or listing.is_symlink():
        give_to_owner(listing)
    if done.exists() or done.is_symlink():
        give_to_owner(done)
    if folder.exists():
        give_to_owner(folder)
        for dirpath, dirnames, filenames in os.walk(folder):
            for name in dirnames:
                give_to_owner(os.path.join(dirpath, name))
            for name in filenames:
                give_to_owner(os.path.join(dirpath, name))
give_to_owner(cache_root)
def whole(path, size):
    return path.exists() and (size is None or path.stat().st_size == size)
def kept_whole():
    try:
        return all(whole(folder / path, size) for path, size, _ in json.loads(listing.read_text()))
    except (OSError, ValueError):
        return False
holds = json.dumps({'repo': repo, **({'revision': os.environ['REVISION']} if os.environ.get('REVISION') else {}), **({'file': wanted_file} if wanted_file else {})})
if done.exists() and (folder / needed).exists() and kept_whole():
    if done.stat().st_size == 0:
        on_disk(done, lambda: done.write_text(holds), '')
    own_tree()
    print('${ALREADY_HERE}', flush=True)
    sys.exit(0)
def fetched(url, use):
    try:
        with opener.open(urllib.request.Request(url, headers=headers)) as answer:
            return use(answer)
    except reach_failures as err:
        report(err, url)
        sys.exit(1)
commit = fetched(f"{endpoint}/api/models/{repo}/revision/{urllib.parse.quote(revision, safe='')}", json.load)['sha']
listed = fetched(f"{endpoint}/api/models/{repo}/tree/{commit}?recursive=true", json.load)
files = [entry for entry in listed if entry.get('type') == 'file']
if not files:
    sys.exit(f'no files found for {repo}@{revision}: check the model name and revision')
if wanted_file:
    files = [entry for entry in files if entry['path'] == wanted_file]
    if not files:
        sys.exit(f'{repo}@{revision} has no file {wanted_file}: check the file picked')
wanted = json.dumps(sorted([entry['path'], entry.get('size'), entry.get('oid')] for entry in files))
def reset():
    shutil.rmtree(folder, ignore_errors=True)
    done.unlink(missing_ok=True)
    folder.mkdir(parents=True)
    listing.write_text(wanted)
if not (listing.exists() and listing.read_text() == wanted and folder.is_dir()):
    on_disk(folder, reset, '')
give_to_owner(folder)
give_to_owner(listing)
total = sum(entry.get('size') or 0 for entry in files)
print(f'{len(files)} files, {total / 1e9:.1f} GB, into {folder}', flush=True)
progress = {'done': 0, 'file': ''}
def tell():
    print('${DOWNLOAD_PROGRESS} ' + json.dumps({'done': progress['done'], 'total': total, 'file': progress['file'], 't': time.monotonic()}), flush=True)
def telling():
    while True:
        time.sleep(1)
        tell()
threading.Thread(target=telling, daemon=True).start()
if done.exists():
    on_disk(done, done.unlink, '')
for entry in files:
    target = folder / entry['path']
    size = entry.get('size')
    url = f"{endpoint}/{repo}/resolve/{commit}/{entry['path']}"
    if whole(target, size):
        own_parents(target.parent)
        give_to_owner(target)
        progress['done'] += size or 0
        print(f"kept {entry['path']}", flush=True)
        continue
    progress['file'] = entry['path']
    part = target.with_name(target.name + '.part')
    def open_part():
        target.parent.mkdir(parents=True, exist_ok=True)
        own_parents(target.parent)
        fh = open(part, 'wb')
        try:
            give_to_owner(part)
        except BaseException:
            fh.close()
            raise
        return fh
    out = on_disk(part, open_part, url)
    def copied(answer):
        got = 0
        while True:
            chunk = answer.read1(1 << 20)
            if not chunk:
                return got
            on_disk(part, lambda: out.write(chunk), url)
            got += len(chunk)
            progress['done'] += len(chunk)
    got = fetched(url, copied)
    on_disk(part, out.close, url)
    if size is not None and got < size:
        report_short(url, got, size)
        sys.exit(1)
    if size is not None and got > size:
        on_disk(part, part.unlink, url)
        report_said(url, f'the answer was {got} bytes, more than the {size} Hugging Face lists for it')
        sys.exit(1)
    on_disk(target, lambda: part.replace(target), url)
    give_to_owner(target)
    print(f"fetched {entry['path']}", flush=True)
if not (folder / needed).exists():
    sys.exit(f'{needed} is missing after downloading {repo}@{revision}: the repository does not have the layout a model server reads')
on_disk(done, lambda: done.write_text(holds), '')
own_tree()
progress['file'] = ''
tell()
print('complete', flush=True)
`;

export interface DownloadReport {
  done: number;
  total: number;
  file: string;
  t: number;
}

export function downloadReportsIn(text: string): DownloadReport[] {
  return text.split('\n').slice(0, -1).flatMap((line) => {
    if (!line.startsWith(`${DOWNLOAD_PROGRESS} `)) return [];
    const report = JSON.parse(line.slice(DOWNLOAD_PROGRESS.length + 1)) as DownloadReport;
    return [{ done: report.done, total: report.total, file: report.file, t: report.t }];
  });
}

const CHECK: Partial<Record<number, string>> = {
  401: 'check the model\'s name or your token: Hugging Face answers 401 for a model it does not have as well as for a token it refuses',
  403: 'check the token for a gated model, and that its account accepted the model\'s terms',
  404: 'check the model name and its revision',
};

export interface JudgedDownload {
  final: boolean;
  why: string;
}

const DISK: Partial<Record<string, string>> = { ENOSPC: 'its disk is full', EROFS: 'its disk is read-only' };

export function judgedDownload(model: string, reported: Reported): JudgedDownload {
  const failure = failureOf(reportedError(reported));
  if (reported.disk !== undefined) {
    const disk = reported.code === undefined ? undefined : DISK[reported.code];
    const why = `${model} could not be written on the machine: ${disk ? `${disk} at ${reported.disk}` : `${reported.disk}: ${reported.said}`}`;
    return failure.kind === 'final' ? { final: true, why } : { final: false, why: `${why}; it is asked again` };
  }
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
  file?: string | undefined;
  folder: string;
  cacheHostPath: string;
  cacheOwner?: CacheOwner | undefined;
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
              ...(job.file ? [{ name: 'FILE', value: job.file }] : []),
              { name: 'FOLDER', value: job.folder },
              { name: 'CACHE', value: CACHE_MOUNT },
              ...(job.cacheOwner ? [
                { name: 'CACHE_UID', value: String(job.cacheOwner.uid) },
                { name: 'CACHE_GID', value: String(job.cacheOwner.gid) },
              ] : []),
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
