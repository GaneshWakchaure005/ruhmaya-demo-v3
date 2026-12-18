import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { BrainerError, modelId, usageSchema } from './contracts.js';
import type { Capability, ImageChunk, ImageOutput, Input, Model, Outputs, Result, Route, SpeechChunk, StreamChunk, Usage } from './contracts.js';

export interface ProviderCall<C extends Capability> {
  capability: C; input: Input<C>; model: Model; route: Route; signal: AbortSignal;
  observe: (update: ProviderMetadata) => void;
}
export type ProviderMetadata = { model?: string; provider?: string; generationId?: string; providerRequestId?: string; usage: Usage };
export interface InferenceProvider {
  discover(signal: AbortSignal): Promise<Model[]>;
  generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>>;
  stream(call: ProviderCall<'text' | 'vision'>): AsyncIterable<StreamChunk>;
  streamSpeech(call: ProviderCall<'speech'>): AsyncIterable<SpeechChunk>;
  streamImage(call: ProviderCall<'image'>): AsyncIterable<ImageChunk>;
  reconcile(generationId: string, signal: AbortSignal): Promise<ProviderMetadata>;
}

const chatPath = '/chat/completions';
const paths = {
  text: chatPath, vision: chatPath, decisions: chatPath, image: '/images',
  transcript: '/audio/transcriptions', speech: '/audio/speech', embeddings: '/embeddings', reranking: '/rerank', video: '/videos'
};
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown) => typeof value === 'string' ? value : undefined;
const idString = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_.:/() -]{1,200}$/.test(value) ? value : undefined;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown) => array(value).filter((item): item is string => typeof item === 'string');
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const integer = (value: unknown) => Number.isSafeInteger(value) ? numeric(value) : undefined;
const invalidResponse = () => new BrainerError('PROVIDER');
const retryableStatus = (status: number) => [408, 425, 429].includes(status) || status >= 500;
const maxResponseBytes = 64 * 1024 * 1024;

function metadata(value: Record<string, unknown>): ProviderMetadata {
  const usage = record(value.usage);
  return {
    model: idString(value.model), provider: idString(value.provider), generationId: idString(value.generation_id ?? value.id),
    usage: usageSchema.parse({
      inputTokens: integer(usage.prompt_tokens ?? usage.input_tokens), outputTokens: integer(usage.completion_tokens ?? usage.output_tokens),
      totalTokens: integer(usage.total_tokens),
      cachedTokens: integer(record(usage.prompt_tokens_details ?? usage.input_tokens_details).cached_tokens),
      audioSeconds: numeric(usage.seconds ?? value.duration), reportedUsd: numeric(usage.cost)
    })
  };
}

async function* bodyChunks(response: Response, signal: AbortSignal) {
  if (!response.body) throw invalidResponse();
  const reader = response.body.getReader();
  let length = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read().catch(() => {
        signal.throwIfAborted();
        throw new BrainerError('PROVIDER', true);
      });
      if (done) return;
      length += value.byteLength;
      if (length > maxResponseBytes) throw invalidResponse();
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function readBytes(response: Response, signal: AbortSignal) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of bodyChunks(response, signal)) chunks.push(chunk);
  return Buffer.concat(chunks);
}
async function readJson(response: Response, signal: AbortSignal) {
  const bytes = await readBytes(response, signal);
  try {
    const value = record(JSON.parse(bytes.toString('utf8')));
    if (value.error) throw invalidResponse();
    return value;
  } catch { throw invalidResponse(); }
}

async function* eventData(response: Response, signal: AbortSignal) {
  const decoder = new TextDecoder();
  const fragments: string[] = [];
  const event: string[] = [];
  for await (const bytes of bodyChunks(response, signal)) {
    const lines = decoder.decode(bytes, { stream: true }).split('\n');
    const trailing = lines.pop() ?? '';
    for (const part of lines) {
      fragments.push(part);
      const line = fragments.join('').replace(/\r$/, '');
      fragments.length = 0;
      if (line.startsWith('data:')) event.push(line.slice(5).replace(/^ /, ''));
      else if (!line && event.length) {
        yield event.join('\n');
        event.length = 0;
      }
    }
    if (trailing) fragments.push(trailing);
  }
}

function eventRecord(event: string) {
  let value: Record<string, unknown>;
  try { value = record(JSON.parse(event)); }
  catch { throw invalidResponse(); }
  if (value.error || value.type === 'error') {
    const status = integer(record(value.error).code);
    throw new BrainerError('PROVIDER', status === undefined || retryableStatus(status), status);
  }
  return value;
}

function imageOutput(item: unknown): ImageOutput {
  const source = record(item);
  return { url: string(source.url ?? record(source.image_url).url), b64: string(source.b64_json), mediaType: string(source.media_type) };
}

function responseMetadata(response: Response): ProviderMetadata {
  return {
    generationId: idString(response.headers.get('x-generation-id')), model: idString(response.headers.get('x-model')),
    provider: idString(response.headers.get('x-provider')),
    providerRequestId: idString(response.headers.get('x-request-id')), usage: {}
  };
}

export class OpenRouter implements InferenceProvider {
  constructor(private readonly key: string, private readonly fetcher: typeof fetch = fetch) {}

  private async send(path: string, signal: AbortSignal, payload?: object, observe?: ProviderCall<Capability>['observe']) {
    if (!this.key) throw new BrainerError('NO_ROUTE');
    let response: Response;
    try {
      response = await this.fetcher('https://openrouter.ai/api/v1' + path, {
        method: payload ? 'POST' : 'GET', signal, redirect: 'error',
        headers: { Authorization: 'Bearer ' + this.key, ...(payload && { 'Content-Type': 'application/json' }) },
        body: payload ? JSON.stringify(payload) : undefined
      });
    } catch {
      signal.throwIfAborted();
      throw new BrainerError('PROVIDER', true);
    }
    observe?.(responseMetadata(response));
    if (response.ok) return response;
    await response.body?.cancel().catch(() => undefined);
    throw new BrainerError('PROVIDER', retryableStatus(response.status), response.status);
  }

  async discover(signal: AbortSignal) {
    const listed = await Promise.all([
      '/models?output_modalities=all', '/images/models', '/embeddings/models', '/videos/models', '/audio/speech/models'
    ].map(async (path, index) => {
      try {
        const data = (await readJson(await this.send(path, signal), signal)).data;
        if (!Array.isArray(data) || (!data.length && index === 0)) throw invalidResponse();
        return data;
      } catch (error) {
        if (index > 0 && error instanceof BrainerError && error.providerStatus === 404) return [];
        throw error;
      }
    }));
    const models = new Map<string, Model>();
    const dedicated = [undefined, 'image', 'embeddings', 'video', 'speech'] as const;
    for (const [index, rows] of listed.entries()) {
      for (const row of rows) {
        const item = record(row);
        const id = modelId.safeParse(item.id);
        if (!id.success) continue;
        const model = models.get(id.data) ?? { id: id.data, name: string(item.name)?.slice(0, 200) ?? id.data, capabilities: [], endpoints: {}, pricing: {}, supportedParameters: [] } as Model;
        const architecture = record(item.architecture);
        const outputs = strings(architecture.output_modalities ?? item.output_modalities);
        const inputs = strings(architecture.input_modalities ?? item.input_modalities);
        const endpoints = strings(item.endpoints).map(endpoint => endpoint.replace(/^\/api\/v1/, ''));
        model.supportedParameters = [...new Set([...model.supportedParameters, ...strings(item.supported_parameters).filter(name => /^[a-z_]{1,64}$/.test(name))])];
        const add = (capability: Capability, endpoint = paths[capability]) => {
          if (!model.capabilities.includes(capability)) model.capabilities.push(capability);
          model.endpoints[capability] = endpoint;
        };
        if (index === 0) {
          if (endpoints.includes(chatPath) || (!endpoints.length && outputs.includes('text'))) {
            if (outputs.includes('text')) {
              add('text');
              if (inputs.includes('image')) add('vision');
              if (model.supportedParameters.includes('structured_outputs')) add('decisions');
            }
            if (outputs.includes('image')) add('image', chatPath);
          }
          for (const capability of ['video', 'image', 'speech', 'embeddings', 'transcript', 'reranking'] as const) {
            if (endpoints.includes(paths[capability])) add(capability);
          }
          if (outputs.includes('transcription')) add('transcript');
          if (outputs.includes('rerank') || outputs.includes('reranking')) add('reranking');
        }
        const capability = dedicated[index];
        if (capability) add(capability);
        if (capability === 'image') model.imageStreaming = item.supports_streaming === true;
        for (const [field, price] of Object.entries(record(item.pricing ?? item.pricing_skus))) {
          if (!/^[a-z0-9_:-]{1,80}$/i.test(field)) continue;
          const amount = numeric(typeof price === 'string' && price.trim() ? Number(price) : price);
          if (amount !== undefined && (index === 0 || !(field in model.pricing))) model.pricing[field] = amount;
        }
        models.set(model.id, model);
      }
    }
    return [...models.values()].filter(model => model.capabilities.length);
  }

  private payload<C extends Capability>(call: ProviderCall<C>, endpoint: string, streaming = false) {
    const { schema, ...input } = call.input as Record<string, unknown>;
    const model = call.model.id;
    const parameters = endpoint === chatPath ? call.route.parameters : {};
    const body = { ...parameters, ...input, model };
    if (call.capability === 'decisions') return { ...body, response_format: { type: 'json_schema', json_schema: { ...record(schema), strict: true } } };
    if (call.capability === 'image' && endpoint === chatPath) {
      const { prompt, size, quality, n } = input;
      if (size || quality || n) throw new BrainerError('PROVIDER', false, 404);
      return { model, messages: [{ role: 'user', content: prompt }], modalities: call.model.capabilities.includes('text') ? ['image', 'text'] : ['image'] };
    }
    if (call.capability === 'image') return streaming ? { ...body, stream: true } : { ...body, response_format: 'url' };
    return streaming ? { ...body, stream: true, stream_options: { include_usage: true } } : body;
  }

  async generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>> {
    const path = call.model.endpoints[call.capability] ?? paths[call.capability];
    if (path !== paths[call.capability] && !(call.capability === 'image' && path === chatPath)) throw new BrainerError('NO_ROUTE');
    if (call.capability === 'video') return await this.video(call, this.payload(call, path)) as Result<C>;
    const response = await this.send(path, call.signal, this.payload(call, path), call.observe);
    if (call.capability === 'speech') {
      const generated = responseMetadata(response);
      const output = { audio: await readBytes(response, call.signal), contentType: response.headers.get('content-type') ?? 'application/octet-stream' };
      if (!output.audio.length) throw invalidResponse();
      return { ...generated, output } as unknown as Result<C>;
    }
    const parsed = await readJson(response, call.signal);
    const generated = metadata(parsed);
    call.observe(generated);
    const headers = responseMetadata(response);
    return {
      ...generated, model: generated.model ?? headers.model, provider: generated.provider ?? headers.provider,
      generationId: generated.generationId ?? headers.generationId, providerRequestId: headers.providerRequestId,
      output: normalize(call.capability, parsed, path)
    } as Result<C>;
  }

  private async video<C extends Capability>(call: ProviderCall<C>, payload: object): Promise<Result<'video'>> {
    let value: Record<string, unknown>;
    try { value = await readJson(await this.send(paths.video, call.signal, payload, call.observe), call.signal); }
    catch (error) {
      if (error instanceof BrainerError && [404, 429].includes(error.providerStatus ?? 0)) throw error;
      // The submission may have reached OpenRouter. Do not submit it a second time.
      throw new BrainerError('PROVIDER', false, error instanceof BrainerError ? error.providerStatus : undefined);
    }
    const jobId = idString(value.id);
    if (!jobId) throw invalidResponse();
    const poll = async () => readJson(await this.send('/videos/' + encodeURIComponent(jobId), call.signal), call.signal);
    let current: ProviderMetadata = { usage: {} };
    for (;;) {
      const { id: _jobId, ...job } = value;
      const update = metadata(job);
      current = {
        model: update.model ?? current.model, provider: update.provider ?? current.provider,
        generationId: update.generationId ?? current.generationId, usage: { ...current.usage, ...Object.fromEntries(Object.entries(update.usage).filter(([, amount]) => amount !== undefined)) }
      };
      call.observe(current);
      if (job.status === 'completed') {
        const signed = strings(job.urls);
        const urls = signed.length ? signed : strings(job.unsigned_urls);
        if (!urls.length) throw invalidResponse();
        return { ...current, output: { jobId, urls, requiresAuthorization: !signed.length } };
      }
      if (!['pending', 'queued', 'in_progress', 'processing'].includes(String(job.status))) throw invalidResponse();
      await delay(5000, undefined, { signal: call.signal });
      try { value = await poll(); }
      catch (error) {
        call.signal.throwIfAborted();
        if (!(error instanceof BrainerError && error.retryable)) throw invalidResponse();
      }
    }
  }

  async *stream(call: ProviderCall<'text' | 'vision'>) {
    const response = await this.send(chatPath, call.signal, this.payload(call, chatPath, true), call.observe);
    for await (const event of eventData(response, call.signal)) {
      if (event === '[DONE]') return;
      const value = eventRecord(event);
      const generated = metadata(value);
      call.observe(generated);
      const choice = record(array(value.choices)[0]);
      const delta = record(choice.delta);
      const text = string(delta.content);
      const toolCalls = array(delta.tool_calls);
      const finishReason = string(choice.finish_reason);
      if (finishReason === 'error') throw new BrainerError('PROVIDER', true);
      const usage = Object.keys(generated.usage).some(key => generated.usage[key as keyof Usage] !== undefined) ? generated.usage : undefined;
      if (text || toolCalls.length || finishReason || usage) yield { text, toolCalls: toolCalls.length ? toolCalls : undefined, finishReason, usage };
    }
    throw new BrainerError('PROVIDER', true);
  }
  async *streamSpeech(call: ProviderCall<'speech'>): AsyncIterable<SpeechChunk> {
    const response = await this.send(paths.speech, call.signal, this.payload(call, paths.speech), call.observe);
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
    if (!contentType.startsWith('audio/') && !contentType.startsWith('application/octet-stream')) {
      await response.body?.cancel().catch(() => undefined);
      throw invalidResponse();
    }
    let delivered = false;
    for await (const audio of bodyChunks(response, call.signal)) {
      if (!audio.length) continue;
      delivered = true;
      yield { audio, contentType };
    }
    if (!delivered) throw invalidResponse();
  }

  async *streamImage(call: ProviderCall<'image'>): AsyncIterable<ImageChunk> {
    if ((call.input.n ?? 1) !== 1) throw new BrainerError('VALIDATION');
    const response = await this.send(paths.image, call.signal, this.payload(call, paths.image, true), call.observe);
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      const data = await readJson(response, call.signal);
      const observed = metadata(data);
      call.observe(observed);
      const output = normalize('image', data, paths.image) as Outputs['image'];
      yield { ...output, partial: false, usage: observed.usage };
      return;
    }
    let completed = false;
    for await (const event of eventData(response, call.signal)) {
      if (event === '[DONE]') {
        if (!completed) throw invalidResponse();
        return;
      }
      const value = eventRecord(event);
      const observed = metadata(value);
      call.observe(observed);
      const partial = value.type === 'image_generation.partial_image';
      if (!partial && value.type !== 'image_generation.completed') continue;
      const image = imageOutput(value);
      if (!image.b64 && !image.url) throw invalidResponse();
      completed ||= !partial;
      yield { images: [image], partial, index: integer(value.partial_image_index), usage: partial ? undefined : observed.usage };
    }
    throw new BrainerError('PROVIDER', true);
  }

  async reconcile(id: string, signal: AbortSignal) {
    const response = await this.send('/generation?id=' + encodeURIComponent(id), signal);
    const data = record((await readJson(response, signal)).data);
    if (!Object.keys(data).length) throw invalidResponse();
    return {
      model: idString(data.model), provider: idString(data.provider_name), generationId: idString(data.id),
      usage: {
        inputTokens: integer(data.native_tokens_prompt ?? data.tokens_prompt), outputTokens: integer(data.native_tokens_completion ?? data.tokens_completion),
        cachedTokens: integer(data.native_tokens_cached), reportedUsd: numeric(data.total_cost)
      }
    };
  }
}

function normalize(capability: Capability, data: Record<string, unknown>, path: string): Outputs[Capability] {
  const choice = record(array(data.choices)[0]);
  const message = record(choice.message);
  if (capability === 'text' || capability === 'vision' || capability === 'decisions') {
    const text = string(message.content) ?? null;
    const toolCalls = array(message.tool_calls);
    const chat = { text, toolCalls: toolCalls.length ? toolCalls : undefined, finishReason: string(choice.finish_reason) };
    if ((text === null && !toolCalls.length) || chat.finishReason === 'error') throw invalidResponse();
    if (capability !== 'decisions') return chat;
    try { return { ...chat, decision: z.json().parse(JSON.parse(text ?? '')) }; } catch { throw invalidResponse(); }
  }
  if (capability === 'image') {
    const images = array(path === chatPath ? message.images : data.data).map(imageOutput);
    if (!images.length || images.some(image => !image.url && !image.b64)) throw invalidResponse();
    return { images };
  }
  if (capability === 'transcript') {
    const text = string(data.text);
    if (text === undefined) throw invalidResponse();
    return { text };
  }
  if (capability === 'embeddings') {
    const parsed = z.array(z.object({ index: z.number().int().nonnegative().optional(), embedding: z.array(z.number()).min(1) })).min(1).safeParse(data.data);
    if (!parsed.success) throw invalidResponse();
    return { vectors: parsed.data.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(row => row.embedding) };
  }
  if (capability === 'reranking') {
    const parsed = z.array(z.object({ index: z.number().int().nonnegative(), relevance_score: z.number() })).safeParse(data.results);
    if (!parsed.success) throw invalidResponse();
    return { results: parsed.data.map(row => ({ index: row.index, score: row.relevance_score })) };
  }
  throw invalidResponse();
}
