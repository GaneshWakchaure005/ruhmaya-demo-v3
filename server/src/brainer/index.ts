import { inferenceMethods } from './inference.js';
import { buildRuntime } from './runtime.js';
export { BrainerError } from './contracts.js';
export type { Capability, Tier, Input, Outputs, Result, StreamChunk, SpeechChunk, ImageChunk, StreamingCapability, StreamOutputs, Usage, ErrorCode, ChatOutput, OperationContext } from './contracts.js';
export type { Brainer, InferenceRequest } from './inference.js';

export interface BrainerClient {
  brainer: ReturnType<typeof inferenceMethods>;
  close(): Promise<void>;
}

export async function createBrainer(env: NodeJS.ProcessEnv = process.env): Promise<BrainerClient> {
  const runtime = await buildRuntime(env);
  return { brainer: inferenceMethods(async () => runtime.inference), close: () => runtime.repository.close() };
}

let shared: Promise<Awaited<ReturnType<typeof buildRuntime>>> | undefined;
export const brainer = inferenceMethods(async () => {
  shared ??= buildRuntime(process.env).catch(error => {
    shared = undefined;
    throw error;
  });
  return (await shared).inference;
});
export { buildRuntime };
