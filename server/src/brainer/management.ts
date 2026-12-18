import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BrainerError, capabilities, configurationSchema, emptyConfiguration, identifier, modelId, tiers } from './contracts.js';
import type { Configuration, Model } from './contracts.js';
import type { InferenceEngine } from './inference.js';
import { promptPrefix, redactText } from './payload.js';
import type { InferenceProvider } from './provider.js';
import { activeVersion } from './repository.js';
import type { Evaluation, Principal, Prompt, Repository, Version } from './repository.js';
import { CaptureStorage } from './storage.js';

export const evaluationSchema = z.object({
  name: identifier,
  tier: z.enum(tiers).default('low'), models: z.array(modelId).min(2).max(4),
  promptId: z.uuid().optional(),
  cases: z.array(z.object({
    input: z.string().min(1).max(50_000), expected: z.string().min(1).max(50_000),
    match: z.enum(['exact', 'contains']).default('exact'),
    variables: z.record(identifier, z.string().max(50_000)).default({})
  }).strict()).min(1).max(10)
}).strict().refine(value => new Set(value.models).size === value.models.length);

export class Management {
  constructor(readonly repository: Repository, readonly provider: InferenceProvider, readonly storage: CaptureStorage, readonly inference: InferenceEngine) {}

  async changeConfig(actor: string, expected: string, raw?: unknown, restore?: string) {
    return this.repository.transaction(async store => {
      const current = await activeVersion(store);
      if (current._id !== expected) throw new BrainerError('CONFLICT');
      const source = restore && restore !== 'initial' ? await store.get('versions', restore) : undefined;
      if (restore && restore !== 'initial' && !source) throw new BrainerError('NOT_FOUND');
      const value = configurationSchema.parse(restore === 'initial' ? emptyConfiguration() : source?.value ?? raw);
      for (const capability of capabilities) {
        for (const tier of tiers) {
          const route = value.routes[capability]?.[tier];
          if (!route || (!restore && isDeepStrictEqual(route, current.value.routes[capability]?.[tier]))) continue;
          for (const id of [route.primary, ...route.fallbacks]) {
            const model = await store.get('models', id);
            if (!model?.capabilities.includes(capability)) throw new BrainerError('VALIDATION');
            if (Object.keys(route.parameters).length && ['vision', 'text', 'decisions'].includes(capability)
              && Object.keys(route.parameters).some(parameter => !model.supportedParameters.includes(parameter))) throw new BrainerError('VALIDATION');
            if (Object.keys(route.parameters).length && !['vision', 'text', 'decisions'].includes(capability)) throw new BrainerError('VALIDATION');
          }
        }
      }
      const version: Version = { _id: randomUUID(), value, createdAt: Date.now(), actor, restoredFrom: restore };
      await store.insert('versions', version);
      await store.put('state', { _id: 'configuration', value: version._id });
      return version;
    });
  }

  async refreshModels() {
    const models = await this.provider.discover(AbortSignal.timeout(15_000));
    if (!models.length) throw new BrainerError('PROVIDER');
    const refreshedAt = new Date().toISOString();
    await this.repository.transaction(async store => {
      await store.replaceModels(models);
      await store.put('state', { _id: 'catalog', value: refreshedAt });
    });
    return { count: models.length, refreshedAt };
  }

  async publishPrompt(actor: string, name: string, template: string) {
    if (!this.storage.vault?.canWrite) throw new BrainerError('CAPTURE');
    const id = randomUUID();
    const variables = [...new Set([...template.matchAll(/\{\{\s*([a-zA-Z][\w.-]{0,127})\s*\}\}/g)].map(match => match[1]))];
    if (variables.length > 100) throw new BrainerError('VALIDATION');
    try {
      await this.storage.vault.write(promptPrefix + id, { requestKey: id, phase: 'template' }, { template: redactText(template) });
    } catch {
      this.storage.captureAlert(id, 'template');
      throw new BrainerError('CAPTURE');
    }
    return this.repository.transaction(async store => {
      const stateId = 'prompt:' + name;
      const head = await store.get('state', stateId);
      const previous = head && await store.get('prompts', head.value);
      const record: Prompt = { _id: id, name, version: (previous?.version ?? 0) + 1, createdAt: Date.now(), actor, variables };
      await store.insert('prompts', record);
      await store.put('state', { _id: stateId, value: id });
      return record;
    });
  }

  async readPrompt(principal: Principal, promptId: string) {
    if (principal.role !== 'admin' && principal.role !== 'operator') throw new BrainerError('FORBIDDEN');
    const prompt = await this.repository.get('prompts', promptId);
    if (!prompt) throw new BrainerError('NOT_FOUND');
    if (!this.storage.vault?.canRead) throw new BrainerError('CAPTURE');
    try {
      const document = await this.storage.vault.read(promptPrefix + promptId, { requestKey: promptId, phase: 'template' });
      return { ...prompt, ...z.object({ template: z.string() }).parse(document) };
    } catch { throw new BrainerError('CAPTURE'); }
  }

  async compare(principal: Principal, input: z.infer<typeof evaluationSchema>, signal: AbortSignal) {
    const version = await activeVersion(this.repository);
    if (!version.value.routes.text?.[input.tier]) throw new BrainerError('NO_ROUTE');
    for (const id of input.models) {
      const model = await this.repository.get('models', id);
      if (!model?.capabilities.includes('text')) throw new BrainerError('VALIDATION');
    }
    const prompt = input.promptId ? await this.readPrompt(principal, input.promptId) : undefined;
    if (prompt && input.cases.some(item => prompt.variables.some(name => !Object.hasOwn(item.variables, name)))) throw new BrainerError('VALIDATION');
    const record: Evaluation = {
      _id: randomUUID(), name: input.name, createdAt: Date.now(), actor: principal.id, cases: input.cases.length, models: []
    };
    const getSummary = (model: string): Evaluation['models'][number] => ({
      model, passed: 0, failed: 0, errors: 0, unknownCosts: 0, meanLatencyMs: 0
    });
    for (const model of input.models) {
      const summary = getSummary(model);
      for (const item of input.cases) {
        if (signal.aborted) throw new BrainerError('CANCELLED');
        const start = Date.now();
        try {
          const system = prompt?.template.replace(/\{\{\s*([a-zA-Z][\w.-]{0,127})\s*\}\}/g, (_match, name: string) => item.variables[name]);
          const result = await this.inference.run('text', input.tier, {
            requestId: randomUUID(), signal,
            input: { messages: [...(system ? [{ role: 'system' as const, content: system }] : []), { role: 'user', content: item.input }] }
          }, undefined, model);
          const text = result?.output.text?.trim() ?? '';
          const expected = item.expected.trim();
          const passed = item.match === 'contains' ? text.includes(expected) : text === expected;
          if (passed) summary.passed++;
          else summary.failed++;
          if (result?.usage.reportedUsd !== undefined) summary.reportedUsd = (summary.reportedUsd ?? 0) + result.usage.reportedUsd;
          else if (result?.usage.estimatedUsd !== undefined) summary.estimatedUsd = (summary.estimatedUsd ?? 0) + result.usage.estimatedUsd;
          else summary.unknownCosts++;
        } catch { summary.errors++; summary.unknownCosts++; }
        summary.meanLatencyMs += (Date.now() - start) / input.cases.length;
      }
      record.models.push(summary);
    }
    await this.repository.transaction(async store => {
      await store.insert('evaluations', record);
    });
    return record;
  }

  async seedLocal(configuration: Configuration, models: Model[]) {
    await this.repository.replaceModels(models);
    const current = await activeVersion(this.repository);
    await this.changeConfig('local', current._id, configuration);
  }
}
