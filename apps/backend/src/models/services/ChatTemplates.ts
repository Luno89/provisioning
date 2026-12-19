import { dependencyFetch } from '@koala/engine-core/http';
import { apiPath, nestedPath } from '@koala/engine-core/url-path';
import { DependencyDownError, reportingFetch, thrownFor, type DependencyReporter } from '../../platform/index.js';
import { CHAT_TEMPLATE_FILES, chatTemplateIn, modelIdProblem } from '../lib/chat-templates.js';
import type { ChatTemplate } from '../lib/tool-call-parsers.js';

export interface ModelSourceFiles {
  card: string | undefined;
  chat: ChatTemplate;
  hfRevision: string;
}

export type ModelSourceRead = ModelSourceFiles | { problem: string };

export interface ChatTemplates {
  readSources(model: string, options: { revision?: string | undefined; token?: string | undefined }): Promise<ModelSourceRead>;
}

export class ChatTemplateUnread extends Error {
  readonly status = 502;
}

const REFUSED = new Set([401, 403]);
const MODEL_CARD_FILE = 'README.md';

export interface ChatTemplatesHttpOptions {
  reporter?: DependencyReporter | undefined;
  fetch?: typeof fetch | undefined;
}

export function chatTemplatesOverHttp(huggingFace: string, options: ChatTemplatesHttpOptions = {}): ChatTemplates {
  const base = huggingFace.replace(/\/+$/, '');
  const baseFetch = options.fetch ?? dependencyFetch;
  const doFetch = options.reporter ? reportingFetch(options.reporter, 'huggingface', baseFetch) : baseFetch;

  async function fetchFile(model: string, revision: string, file: string, headers: Record<string, string>): Promise<{ status: number; body?: string; commit?: string }> {
    let answer: Response;
    try {
      answer = await doFetch(base + apiPath`/${nestedPath(model)}/resolve/${revision}/${file}`, { headers });
    } catch (err) {
      if (err instanceof DependencyDownError) throw err;
      throw new ChatTemplateUnread(`Koala could not reach Hugging Face for ${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const commit = answer.headers.get('x-repo-commit')?.trim() || undefined;
    if (!answer.ok) {
      await answer.body?.cancel();
      if (answer.status === 404 || REFUSED.has(answer.status)) return { status: answer.status };
      const problem = new ChatTemplateUnread(`Hugging Face did not answer for ${model}: it answered ${answer.status}`);
      if (options.reporter) throw thrownFor(options.reporter, 'huggingface', Object.assign(problem, { status: answer.status }));
      throw problem;
    }
    return { status: answer.status, body: await answer.text(), ...(commit ? { commit } : {}) };
  }

  return {
    async readSources(model, { revision, token }) {
      const problem = modelIdProblem(model);
      if (problem) return { problem };
      const ref = revision?.trim() || 'main';
      const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};

      const cardResponse = await fetchFile(model, ref, MODEL_CARD_FILE, headers);
      if (REFUSED.has(cardResponse.status)) {
        return { problem: `Hugging Face would not show ${model}'s model files (${cardResponse.status}): the model is gated or does not exist. Check its name, or give a Hugging Face token that may read it` };
      }
      const card = cardResponse.status === 200 ? cardResponse.body : undefined;
      let hfRevision = cardResponse.commit;

      for (const file of CHAT_TEMPLATE_FILES) {
        const res = await fetchFile(model, ref, file, headers);
        if (res.status === 404) continue;
        if (REFUSED.has(res.status)) {
          return { problem: `Hugging Face would not show ${model}'s model files (${res.status}): the model is gated or does not exist. Check its name, or give a Hugging Face token that may read it` };
        }
        hfRevision ??= res.commit;
        const found = chatTemplateIn(file, res.body ?? '');
        if ('unreadable' in found) return { problem: `${model}'s chat template cannot be read: ${found.unreadable}` };
        if ('template' in found) return { card, chat: found, hfRevision: hfRevision ?? ref };
      }
      return { card, chat: { none: true }, hfRevision: hfRevision ?? ref };
    },
  };
}
