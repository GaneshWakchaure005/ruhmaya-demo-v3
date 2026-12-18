import { z } from 'zod';

export const capabilities = ['text', 'vision', 'image', 'transcript', 'speech', 'embeddings', 'reranking', 'decisions', 'video'] as const;
export const tiers = ['low', 'medium', 'high'] as const;
export type Capability = typeof capabilities[number];
export type Tier = typeof tiers[number];
export const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const modelId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,199}$/);
export const dollars = z.number().nonnegative().max(1_000_000);
export const json = z.json();
const text = z.string().min(1).max(1_000_000);
const media = z.string().max(36_000_000).regex(/^(https:\/\/|data:(image|audio|video)\/)/);
const audio = z.object({ data: z.base64().max(35_000_000), format: z.enum(['wav', 'mp3', 'flac', 'm4a', 'ogg', 'webm', 'aac', 'mp4', 'mpeg', 'x-m4a']) }).strict();
const content = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text }).strict(),
  z.object({ type: z.literal('image_url'), image_url: z.object({ url: media, detail: z.enum(['auto', 'low', 'high']).optional() }).strict() }).strict(),
  z.object({ type: z.literal('video_url'), video_url: z.object({ url: media }).strict() }).strict(),
  z.object({ type: z.literal('input_audio'), input_audio: audio }).strict()
]);
const message = z.object({
  role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']),
  content: z.union([text, z.array(content).min(1).max(24), z.null()]),
  tool_call_id: identifier.optional(),
  tool_calls: z.array(z.object({ id: identifier, type: z.literal('function'), function: z.object({ name: identifier, arguments: z.string().max(1_000_000) }).strict() }).strict()).max(32).optional()
}).strict().superRefine((message, ctx) => {
  if (message.role === 'tool' && (!message.tool_call_id || typeof message.content !== 'string')) {
    ctx.addIssue({ code: 'custom', message: 'Tool messages require an ID and string content' });
  }
  if (message.tool_calls && message.role !== 'assistant') ctx.addIssue({ code: 'custom', message: 'Only assistant messages can include calls' });
  if (message.content === null && !message.tool_calls?.length) ctx.addIssue({ code: 'custom', message: 'Missing message content' });
  if (Array.isArray(message.content) && message.role !== 'user') ctx.addIssue({ code: 'custom', message: 'Media requires a user message' });
});
const maxTokens = z.number().int().positive().max(1_000_000);
export const parameters = z.object({
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: maxTokens.optional(),
  seed: z.number().int().optional()
}).strict();
const chat = parameters.extend({
  messages: z.array(message).min(1).max(256),
  tools: z.array(z.object({
    type: z.literal('function'),
    function: z.object({ name: identifier, description: z.string().max(10000).optional(), parameters: z.record(z.string(), json).optional(), strict: z.boolean().optional() }).strict()
  }).strict()).max(64).optional()
}).strict();
export const inputs = {
  text: chat.refine(input => input.messages.every(message => !Array.isArray(message.content) || message.content.every(part => part.type === 'text'))),
  vision: chat.refine(input => input.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'))),
  decisions: chat.extend({
    schema: z.object({ name: identifier, schema: z.record(z.string(), json) }).strict()
  }).strict(),
  image: z.object({ prompt: text, size: z.string().regex(/^\d{2,5}x\d{2,5}$/).optional(), n: z.number().int().min(1).max(10).optional(), quality: z.enum(['auto', 'high', 'medium', 'low', 'standard', 'hd']).optional() }).strict(),
  transcript: z.object({ input_audio: audio, language: z.string().regex(/^[a-z]{2,3}$/).optional(), prompt: text.optional(), temperature: z.number().min(0).max(1).optional() }).strict(),
  speech: z.object({ input: text, voice: z.string().min(1).max(128), response_format: z.enum(['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm']).optional(), speed: z.number().min(.25).max(4).optional(), instructions: text.optional() }).strict(),
  embeddings: z.object({ input: z.union([text, z.array(text).min(1).max(2048)]), dimensions: z.number().int().positive().optional() }).strict(),
  reranking: z.object({ query: text, documents: z.array(z.union([text, z.object({ text: text.optional(), image: media.optional() }).strict().refine(doc => !!(doc.text || doc.image))])).min(1).max(2048), top_n: z.number().int().positive().optional() }).strict(),
  video: z.object({ prompt: text, aspect_ratio: z.string().regex(/^\d{1,3}:\d{1,3}$/).optional(), duration: z.number().int().min(1).max(600).optional(), resolution: z.string().regex(/^(?:\d{3,4}p|[124]K)$/).optional(), generate_audio: z.boolean().optional(),
    frame_images: z.array(z.object({ type: z.literal('image_url'), frame_type: z.enum(['first_frame', 'last_frame']),
      image_url: z.object({ url: media }).strict() }).strict()).max(2).optional()
  }).strict()
};
export type Input<C extends Capability> = z.input<(typeof inputs)[C]>;

export const usageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(), cachedTokens: z.number().int().nonnegative().optional(),
  audioSeconds: z.number().nonnegative().optional(), reportedUsd: z.number().nonnegative().optional(), estimatedUsd: z.number().nonnegative().optional()
});
export type Usage = z.infer<typeof usageSchema>;
export type AttemptCost = { currency: 'USD' } & (
  { source: 'pending' } | { source: 'provider-reported' | 'estimated'; amount: number }
);
export type ChatOutput = { text: string | null; finishReason?: string; toolCalls?: unknown[] };
export type Outputs = {
  text: ChatOutput; vision: ChatOutput; decisions: ChatOutput & { decision: z.infer<typeof json> };
  image: { images: ImageOutput[] };
  transcript: { text: string };
  speech: { audio: Uint8Array; contentType: string };
  embeddings: { vectors: number[][] };
  reranking: { results: { index: number; score: number }[] };
  video: { jobId: string; urls: string[]; requiresAuthorization?: boolean };
};
export interface Result<C extends Capability> {
  output: Outputs[C]; model?: string; provider?: string; generationId?: string; providerRequestId?: string; usage: Usage;
}
export type ImageOutput = { url?: string; b64?: string; mediaType?: string };
export type StreamChunk = { text?: string; toolCalls?: unknown[]; finishReason?: string; usage?: Usage };
export type SpeechChunk = Outputs['speech'];
export type ImageChunk = { images: ImageOutput[]; partial: boolean; index?: number; usage?: Usage };
export type StreamOutputs = { text: StreamChunk; vision: StreamChunk; speech: SpeechChunk; image: ImageChunk };
export type StreamingCapability = keyof StreamOutputs;
export const captureSchema = z.object({
  request: z.boolean().default(true), response: z.boolean().default(true), system: z.boolean().default(true),
  toolDefinitions: z.boolean().default(true), toolCalls: z.boolean().default(true), toolResults: z.boolean().default(true),
  media: z.boolean().default(true), failure: z.enum(['open', 'closed']).default('open')
}).strict();
export type CapturePolicy = z.infer<typeof captureSchema>;
export const routeSchema = z.object({
  primary: modelId, fallbacks: z.array(modelId).max(4).default([]),
  parameters: parameters.default({}), timeoutMs: z.number().int().min(100).max(300_000).default(30_000),
  deadlineMs: z.number().int().min(100).max(900_000).default(90_000), retries: z.number().int().min(0).max(3).default(1),
  concurrency: z.number().int().min(1).max(500).default(8), reserveUsd: dollars.default(.1)
}).strict().refine(route => new Set([route.primary, ...route.fallbacks]).size === 1 + route.fallbacks.length, 'Duplicate route models');

const configurationBase = z.object({
  routes: z.partialRecord(z.enum(capabilities), z.partialRecord(z.enum(tiers), routeSchema)),
  monthlyBudgetUsd: dollars.nullable().default(null),
  requestsPerMinute: z.number().int().min(1).max(100_000).default(60),
  capture: captureSchema.default(() => captureSchema.parse({})),
  retention: z.unknown().optional()
}).strict().transform(({ retention: _legacy, ...config }) => config);

function stripProvider(route: unknown) {
  if (!route || typeof route !== 'object' || Array.isArray(route)) return route;
  const { provider: _provider, ...clean } = route as Record<string, unknown>;
  return clean;
}

function migrateConfiguration(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const value = raw as Record<string, unknown>;
  if (!('applications' in value) && !('providerEnabled' in value)) return raw;
  const applications = Array.isArray(value.applications) ? value.applications : [];
  const app = applications.find(item => item && typeof item === 'object' && (item as Record<string, unknown>).enabled !== false)
    ?? applications[0];
  const appValue = app && typeof app === 'object' ? app as Record<string, unknown> : undefined;
  const { applications: _applications, providerEnabled: _providerEnabled, ...rest } = value;
  if (rest.routes && typeof rest.routes === 'object' && !Array.isArray(rest.routes)) {
    rest.routes = Object.fromEntries(Object.entries(rest.routes as Record<string, unknown>).map(([capability, routes]) => [
      capability,
      routes && typeof routes === 'object' && !Array.isArray(routes)
        ? Object.fromEntries(Object.entries(routes as Record<string, unknown>).map(([tier, route]) => [tier, stripProvider(route)]))
        : routes
    ]));
  }
  return {
    ...rest,
    monthlyBudgetUsd: rest.monthlyBudgetUsd ?? appValue?.monthlyBudgetUsd ?? null,
    requestsPerMinute: rest.requestsPerMinute ?? appValue?.requestsPerMinute ?? 60,
    capture: rest.capture ?? appValue?.capture ?? {}
  };
}

export const configurationSchema = z.preprocess(migrateConfiguration, configurationBase);
export type Route = z.infer<typeof routeSchema>;
export type Configuration = z.infer<typeof configurationSchema>;
export const emptyConfiguration = (): Configuration => configurationSchema.parse({ routes: {} });

const errorMessages = {
  VALIDATION: 'Invalid input', UNAUTHENTICATED: 'Authentication required', FORBIDDEN: 'Access denied',
  NOT_FOUND: 'Resource not found', CONFLICT: 'The resource has changed or the request ID has already been used',
  NO_ROUTE: 'No route is configured', RATE_LIMIT: 'Rate limit exceeded', BUDGET: 'Budget limit exceeded',
  BUSY: 'Route concurrency limit reached', CIRCUIT_OPEN: 'Provider circuit is open', CANCELLED: 'Request cancelled',
  TIMEOUT: 'Request timed out', PROVIDER: 'Provider request failed', CAPTURE: 'Payload operation failed',
  INTERNAL: 'Internal service error'
} as const;
export type ErrorCode = keyof typeof errorMessages;
export class BrainerError extends Error {
  constructor(public readonly code: ErrorCode, public readonly retryable = false, public readonly providerStatus?: number) {
    super(errorMessages[code]);
    this.name = 'BrainerError';
  }
}
export function errorOf(error: unknown, signal?: AbortSignal): BrainerError {
  if (signal?.aborted) return signal.reason instanceof BrainerError ? signal.reason : new BrainerError('CANCELLED');
  if (error instanceof BrainerError) return error;
  return new BrainerError(error instanceof z.ZodError ? 'VALIDATION' : 'INTERNAL');
}
export const operationContext = z.object({
  feature: identifier, operationId: identifier, promptVersion: identifier, outputFormat: identifier,
  clientId: identifier.optional(), sessionId: identifier.optional(),
  source: z.object({ kind: identifier, id: identifier, version: identifier.optional() }).strict().optional(),
  capture: z.enum(['metadata', 'private-r2'])
}).strict();
export type OperationContext = z.infer<typeof operationContext>;
export const requestContext = z.object({ requestId: identifier, operation: operationContext.optional() }).strict();
export interface Model {
  id: string;
  name: string;
  capabilities: Capability[];
  pricing: Record<string, number>;
  supportedParameters: string[];
  imageStreaming?: boolean;
  endpoints: Partial<Record<Capability, string>>;
}
