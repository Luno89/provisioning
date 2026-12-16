import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { DependencyDownError, type DependencyReporter } from '../../platform/lib/dependencies.js';
import { chatTemplatesOverHttp, ChatTemplateUnread } from './ChatTemplates.js';

const HF = 'https://hf.test';
const hf = interceptHttp();
const templates = chatTemplatesOverHttp(HF);

describe('reading a model\'s card, chat template and revision from Hugging Face', () => {
  it('reads README.md and chat_template.jinja together, capturing the resolved commit revision and sending the token', async () => {
    const asked: [string, string | null][] = [];
    hf.use(http.get(`${HF}/Qwen/Qwen3.6-27B/resolve/main/:file`, ({ request, params }) => {
      asked.push([String(params.file), request.headers.get('authorization')]);
      if (params.file === 'README.md') return new HttpResponse('Use --tool-call-parser qwen3_coder', { headers: { 'x-repo-commit': 'rev-123' } });
      if (params.file === 'chat_template.jinja') return new HttpResponse('{{ jinja }}', { headers: { 'x-repo-commit': 'rev-123' } });
      return new HttpResponse(null, { status: 404 });
    }));
    expect(await templates.readSources('Qwen/Qwen3.6-27B', { token: 'hf_token' })).toEqual({
      card: 'Use --tool-call-parser qwen3_coder',
      chat: { template: '{{ jinja }}' },
      hfRevision: 'rev-123',
    });
    expect(asked).toEqual([['README.md', 'Bearer hf_token'], ['chat_template.jinja', 'Bearer hf_token']]);
  });

  it('goes on to tokenizer_config.json and then chat_template.json when earlier files are missing or hold no template', async () => {
    hf.use(http.get(`${HF}/a/b/resolve/6.0bpw/:file`, ({ params }) => {
      if (params.file === 'tokenizer_config.json') return HttpResponse.json({ model_max_length: 1 });
      if (params.file === 'chat_template.json') return HttpResponse.json({ chat_template: '{{ processor }}' }, { headers: { 'x-repo-commit': 'rev-6bpw' } });
      return new HttpResponse(null, { status: 404 });
    }));
    expect(await templates.readSources('a/b', { revision: '6.0bpw' })).toEqual({
      card: undefined,
      chat: { template: '{{ processor }}' },
      hfRevision: 'rev-6bpw',
    });
  });

  it('says a model ships no template and uses the requested ref when no commit header is returned', async () => {
    hf.use(http.get(`${HF}/mistralai/Small/resolve/main/:file`, () => new HttpResponse(null, { status: 404 })));
    expect(await templates.readSources('mistralai/Small', {})).toEqual({
      card: undefined,
      chat: { none: true },
      hfRevision: 'main',
    });
  });

  it('says what to do when Hugging Face refuses access, or a file cannot be read', async () => {
    hf.use(http.get(`${HF}/meta-llama/Gated/resolve/main/:file`, () => new HttpResponse(null, { status: 401 })));
    expect(await templates.readSources('meta-llama/Gated', {})).toEqual({
      problem: 'Hugging Face would not show meta-llama/Gated\'s model files (401): the model is gated or does not exist. Check its name, or give a Hugging Face token that may read it',
    });
    hf.use(http.get(`${HF}/a/broken/resolve/main/:file`, ({ params }) => (params.file === 'tokenizer_config.json' ? new HttpResponse('<html>') : new HttpResponse(null, { status: 404 }))));
    expect(await templates.readSources('a/broken', {})).toEqual({ problem: 'a/broken\'s chat template cannot be read: tokenizer_config.json is not JSON' });
    expect(await templates.readSources('not-a-model', {})).toEqual({ problem: 'not-a-model is not a Hugging Face model: name it as owner/model' });
  });

  it('reports to the outside-dependencies layer and fails clearly when Hugging Face does not answer', async () => {
    const reporter = mock<DependencyReporter>();
    reporter.failed.mockImplementation((_dep, err) => new DependencyDownError('huggingface', '2026-12-16T15:00:00.000Z', String(err)));
    const reported = chatTemplatesOverHttp(HF, { reporter });

    hf.use(http.get(`${HF}/a/busy/resolve/main/:file`, () => new HttpResponse(null, { status: 503 })));
    await expect(templates.readSources('a/busy', {})).rejects.toBeInstanceOf(ChatTemplateUnread);
    await expect(reported.readSources('a/busy', {})).rejects.toBeInstanceOf(DependencyDownError);
    expect(reporter.failed).toHaveBeenCalledWith('huggingface', expect.anything());

    hf.use(http.get(`${HF}/a/down/resolve/main/:file`, () => HttpResponse.error()));
    const down = await templates.readSources('a/down', {}).then(() => undefined, (err: unknown) => err);
    expect(down).toBeInstanceOf(ChatTemplateUnread);
    expect((down as ChatTemplateUnread).message).toMatch(/^Koala could not reach Hugging Face for a\/down: /);
  });
});
