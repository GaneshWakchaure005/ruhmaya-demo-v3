import { constants, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, privateDecrypt, publicEncrypt, randomBytes, scryptSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { BrainerError } from './contracts.js';
import type { CapturePolicy } from './contracts.js';
import type { ObjectStore } from './object-store.js';
import type { CapturePhase } from './repository.js';

const zip = promisify(gzip);
const unzip = promisify(gunzip);
export const payloadPrefix = 'r2store_payload/v1/';
export const promptPrefix = 'r2store_prompt/v1/';
export const maxCaptureBytes = 4 * 1024 * 1024;
const maxEnvelopeBytes = maxCaptureBytes * 2;
export type Binding = { requestKey: string; phase: CapturePhase | 'template' };
type EncryptionContext = Record<string, string>;
export interface KeyWriter { wrap(key: Uint8Array, context: EncryptionContext): Promise<Uint8Array> }
export interface KeyReader { unwrap(key: Uint8Array, context: EncryptionContext): Promise<Uint8Array> }

function rsaKey(key: KeyObject) {
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('Payload wrapping requires RSA keys of at least 2048 bits');
  }
  return key;
}

function oaepOptions(key: KeyObject, context: EncryptionContext) {
  return {
    key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256',
    oaepLabel: Buffer.from(JSON.stringify(context))
  };
}

function aesWrappingKeys(master: Buffer) {
  const aad = (context: EncryptionContext) => Buffer.from(JSON.stringify(context));
  const writer: KeyWriter = {
    async wrap(key, context) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', master, nonce);
      cipher.setAAD(aad(context));
      const sealed = Buffer.concat([cipher.update(key), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), sealed]);
    }
  };
  const reader: KeyReader = {
    async unwrap(bytes, context) {
      const decipher = createDecipheriv('aes-256-gcm', master, bytes.subarray(0, 12));
      decipher.setAAD(aad(context));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    }
  };
  return { writer, reader };
}

export async function loadWrappingKeys(publicPath?: string, privatePath?: string, secret?: string) {
  const cleanSecret = secret?.trim() || undefined;
  if (cleanSecret && (publicPath || privatePath)) {
    throw new Error('Set either BRAINER_PAYLOAD_SECRET or RSA key files');
  }
  if (cleanSecret) {
    if (cleanSecret.length < 32 || cleanSecret.length > 512) {
      throw new Error('Set BRAINER_PAYLOAD_SECRET to 32 to 512 characters');
    }
    return aesWrappingKeys(scryptSync(cleanSecret, 'brainer-payload-wrap-v1', 32));
  }
  const [publicPem, privatePem] = await Promise.all([
    publicPath ? readFile(publicPath) : undefined,
    privatePath ? readFile(privatePath) : undefined
  ]);
  try {
    const publicKey = publicPem && rsaKey(createPublicKey(publicPem));
    const privateKey = privatePem && rsaKey(createPrivateKey(privatePem));
    if (publicKey && privateKey) {
      const format = { type: 'spki', format: 'der' } as const;
      if (!publicKey.export(format).equals(createPublicKey(privateKey).export(format))) {
        throw new Error('Payload public and private keys do not match');
      }
    }
    const writer: KeyWriter | undefined = publicKey && {
      async wrap(key, context) { return publicEncrypt(oaepOptions(publicKey, context), key); }
    };
    const reader: KeyReader | undefined = privateKey && {
      async unwrap(key, context) { return privateDecrypt(oaepOptions(privateKey, context), key); }
    };
    return { writer, reader };
  } finally {
    privatePem?.fill(0);
  }
}

export function localKeys() {
  return aesWrappingKeys(randomBytes(32));
}

function contextFor(binding: Binding) {
  return {
    request: binding.requestKey, phase: binding.phase, service: 'brainer-v1'
  };
}
const envelopeSchema = z.object({
  v: z.literal(1), iv: z.base64().length(16), tag: z.base64().length(24), key: z.base64().max(16000),
  ciphertext: z.base64().max(maxEnvelopeBytes)
}).strict();

async function retry<T>(fn: () => Promise<T>) {
  for (let failure = 0; ; failure++) {
    try { return await fn(); }
    catch (error) {
      if (failure === 2) throw error;
      await delay(50 * (2 ** failure) + Math.random() * 50);
    }
  }
}

export class PayloadVault {
  constructor(readonly objects: ObjectStore, private readonly writer?: KeyWriter, private readonly reader?: KeyReader) {}
  get canWrite() { return !!this.writer; }
  get canRead() { return !!this.reader; }

  async write(key: string, binding: Binding, document: unknown) {
    if (!this.writer) throw new BrainerError('CAPTURE');
    const source = Buffer.from(JSON.stringify(document));
    if (source.length > maxCaptureBytes) throw new BrainerError('CAPTURE');
    const compressed = await zip(source);
    const dataKey = randomBytes(32);
    try {
      const nonce = randomBytes(12);
      const context = contextFor(binding);
      const cipher = createCipheriv('aes-256-gcm', dataKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
      const wrapped = await retry(() => this.writer!.wrap(dataKey, context));
      const envelope = Buffer.from(JSON.stringify({
        v: 1, iv: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
        key: Buffer.from(wrapped).toString('base64'), ciphertext: ciphertext.toString('base64')
      }));
      await retry(() => this.objects.write(key, envelope));
    } finally {
      dataKey.fill(0);
      compressed.fill(0);
      source.fill(0);
    }
  }
  async read(key: string, binding: Binding) {
    if (!this.reader) throw new BrainerError('CAPTURE');
    const blob = await this.objects.read(key, maxEnvelopeBytes);
    const envelope = envelopeSchema.parse(JSON.parse(Buffer.from(blob).toString('utf8')));
    const context = contextFor(binding);
    const dataKey = await this.reader.unwrap(Buffer.from(envelope.key, 'base64'), context);
    try {
      const decipher = createDecipheriv('aes-256-gcm', dataKey, Buffer.from(envelope.iv, 'base64'));
      decipher.setAAD(Buffer.from(JSON.stringify(context)));
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      const compressed = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]);
      return JSON.parse((await unzip(compressed, { maxOutputLength: maxCaptureBytes })).toString('utf8')) as unknown;
    } finally { dataKey.fill(0); }
  }
}

const secretField = /^(?:[a-z0-9]+_)*(a(pi_?key|uthorization)|proxy_authorization|cookie|set_cookie|headers|pass(word|phrase|wd)|secret|credential|credentials|(access|refresh|session|auth|id|bearer|bot|api)_?token|token|private_?key|client_?secret|secret_?access_?key|access_?key_?id|signature|connection_?string|mongodb_?uri)$/i;
const mediaField = /^(image|images|image_url|video|video_url|audio|input_audio|file|files|frame_images|url|urls|unsigned_urls|b64|b64_json)$/i;
const redacted = '[REDACTED]';
export function redactText(text: string) {
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, redacted)
    .replace(/\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|redis|mysql):\/\/[^\s<>"']+/gi, redacted)
    .replace(/\bhttps?:\/\/[^\s<>"'\\]+/gi, value => {
      try {
        const url = new URL(value);
        if (url.username || url.password || url.search || url.hash) return url.origin + url.pathname;
        return value;
      } catch { return redacted; }
    })
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/gi, redacted)
    .replace(/\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|(?:ghp_|github_pat_|gho_|xox[baprs]-)[A-Za-z0-9_-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, redacted)
    .replace(/\b((?:authorization|password|passwd|api[-_ ]?key|client[-_ ]?secret|secret(?:[-_ ]?access[-_ ]?key)?|(?:access|refresh|session)[-_ ]?token|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;}]+)/gi, '$1' + redacted)
    .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, redacted)
    .replace(/data:(?:image|audio|video)\/[^;,\s]+;base64,[A-Za-z0-9+/=]+/gi, '[inline media omitted]');
}

export function redact(value: unknown, allowMedia: boolean, depth = 0): unknown {
  if (depth > 48) return '[depth limit]';
  if (typeof value === 'string') {
    if (/^\s*[\[{]/.test(value) && value.length < maxCaptureBytes) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed && typeof parsed === 'object') return JSON.stringify(redact(parsed, allowMedia, depth + 1));
      } catch { /* free-form text */ }
    }
    return redactText(value);
  }
  if (value instanceof Uint8Array) return undefined;
  if (Array.isArray(value)) return value.map(item => redact(item, allowMedia, depth + 1)).filter(item => item !== undefined);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    if (/^(b64|b64_json|bytes)$/i.test(key) || (/^data$/i.test(key) && 'format' in value)) return [];
    if (mediaField.test(key) && !allowMedia) return [];
    if (secretField.test(key.replace(/-/g, '_').replace(/^api_key$/i, 'apikey'))) return [[key, redacted]];
    const safe = redact(child, allowMedia, depth + 1);
    return safe === undefined ? [] : [[key, safe]];
  }));
}

export function requestCapture(input: Record<string, unknown>, policy: CapturePolicy) {
  const { messages, tools, ...body } = input;
  const selected: Record<string, unknown> = policy.request ? { ...body } : {};
  if (policy.toolDefinitions && tools) selected.tools = tools;
  if (Array.isArray(messages)) {
    const kept = messages.flatMap<Record<string, unknown>>((message: Record<string, unknown>) => {
      const { role, content, tool_calls, tool_call_id } = message;
      if (role === 'system' || role === 'developer') return policy.system ? [{ role, content }] : [];
      if (role === 'tool') return policy.toolResults ? [{ role, content, tool_call_id }] : [];
      const chosen = Array.isArray(content)
        ? content.filter(part => part.type === 'text' ? policy.request : policy.media)
        : policy.request ? content : undefined;
      const calls = policy.toolCalls ? tool_calls : undefined;
      if ((chosen === undefined || (Array.isArray(chosen) && !chosen.length)) && !calls) return [];
      return [{ role, content: chosen, tool_calls: calls }];
    });
    if (kept.length) selected.messages = kept;
  }
  if (policy.media) {
    for (const [key, value] of Object.entries(body)) if (mediaField.test(key)) selected[key] = value;
    if (!policy.request && Array.isArray(body.documents)) {
      const references = body.documents.flatMap((item: unknown, index) => item && typeof item === 'object' && 'image' in item ? [{ index, image: item.image }] : []);
      if (references.length) selected.documents = references;
    }
  }
  return redact(selected, policy.media);
}

export function responseCapture(output: unknown, policy: CapturePolicy): unknown {
  if (Array.isArray(output)) return output.map(chunk => responseCapture(chunk, policy)).filter(chunk => chunk !== undefined);
  if (!output || typeof output !== 'object') return policy.response ? redact(output, policy.media) : undefined;
  const filtered = Object.fromEntries(Object.entries(output).filter(([key]) => {
    if (key === 'toolCalls') return policy.toolCalls;
    return mediaField.test(key) ? policy.media : policy.response;
  }));
  return Object.keys(filtered).length ? redact(filtered, policy.media) : undefined;
}
