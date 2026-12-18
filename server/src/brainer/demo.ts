import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { capabilities, configurationSchema, tiers } from './contracts.js';
import type { Capability, Model, Outputs, Result } from './contracts.js';
import type { InferenceProvider, ProviderCall, ProviderMetadata } from './provider.js';

const endpoints = {
  text: '/chat/completions', vision: '/chat/completions', decisions: '/chat/completions', image: '/images',
  transcript: '/audio/transcriptions', speech: '/audio/speech', embeddings: '/embeddings', reranking: '/rerank', video: '/videos'
};
export const demoModels: Model[] = [
  ['local/compact', 'Local Compact', .000001],
  ['local/standard', 'Local Standard', .000002],
  ['local/extended', 'Local Extended', .000004]
].map(([id, name, price]) => ({
  id: id as string, name: name as string, capabilities: [...capabilities], endpoints, imageStreaming: true,
  pricing: { prompt: price as number, completion: (price as number) * 2 },
  supportedParameters: ['temperature', 'max_tokens', 'top_p', 'seed', 'structured_outputs']
}));

export function localConfiguration() {
  return configurationSchema.parse({
    routes: Object.fromEntries(capabilities.map(capability => [capability, Object.fromEntries(tiers.map((tier, index) => [tier, {
      primary: demoModels[index].id, retries: 0, reserveUsd: .01
    }]))]))
  });
}

const fakeMetadata = (model: string): ProviderMetadata => ({
  model, generationId: 'gen-' + randomUUID(), provider: 'Local simulator', usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20, reportedUsd: .000028 }
});
export class DemoProvider implements InferenceProvider {
  async discover() { return demoModels; }
  async generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>> {
    await delay(45 + Math.random() * 75, undefined, { signal: call.signal });
    const last = (call.input as { messages?: { content: unknown }[] }).messages?.at(-1)?.content;
    const text = typeof last === 'string' ? last : 'Local preview response';
    const chat = { text, finishReason: 'stop' };
    const outputs: Outputs = {
      text: chat, vision: chat, decisions: { ...chat, decision: { text } },
      image: { images: [{ url: 'https://example.com/local-image.png' }] }, transcript: { text: 'Local transcription' },
      speech: { audio: new Uint8Array([0, 0]), contentType: 'audio/pcm' },
      embeddings: { vectors: (Array.isArray((call.input as { input?: unknown }).input) ? (call.input as { input: string[] }).input : ['']).map(() => [.1, .2, .3]) },
      reranking: { results: [{ index: 0, score: .95 }] }, video: { jobId: 'local-video', urls: ['https://example.com/local-video.mp4'] }
    };
    return { ...fakeMetadata(call.model.id), output: outputs[call.capability] };
  }
  async *stream(call: ProviderCall<'text' | 'vision'>) {
    const reply = await this.generate(call);
    call.observe(reply);
    for (const word of (reply.output.text ?? '').split(/(?<=\s)/)) yield { text: word };
    yield { finishReason: 'stop', usage: reply.usage };
  }
  async *streamSpeech(call: ProviderCall<'speech'>) {
    const reply = await this.generate(call);
    call.observe(reply);
    yield reply.output;
  }
  async *streamImage(call: ProviderCall<'image'>) {
    const reply = await this.generate(call);
    call.observe(reply);
    yield { ...reply.output, usage: reply.usage, partial: false };
  }
  async reconcile() { return { usage: {} }; }
}
