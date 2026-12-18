import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RuhmayaOptions } from './app.js';

type DeploymentOptions = Omit<RuhmayaOptions, 'env'>;

export type ConfigureRuhmaya =
  (env: Readonly<NodeJS.ProcessEnv>) => DeploymentOptions | Promise<DeploymentOptions>;

/** Use fixed messages that name settings and never include their values. */
export class DeploymentConfigurationError extends Error {}

export async function loadRuhmayaDeployment(env: NodeJS.ProcessEnv): Promise<RuhmayaOptions> {
  const modulePath = env.RUHMAYA_DEPLOYMENT_MODULE?.trim();
  if (!modulePath) return { env };

  const location = pathToFileURL(resolve(modulePath)).href;
  const { configureRuhmaya } = await import(location).catch((error: unknown) => {
    throw new Error('Could not load RUHMAYA_DEPLOYMENT_MODULE', { cause: error });
  });
  if (typeof configureRuhmaya !== 'function') {
    throw new Error('RUHMAYA_DEPLOYMENT_MODULE must export configureRuhmaya');
  }

  let options: DeploymentOptions;
  try {
    options = await configureRuhmaya(env);
  } catch (error) {
    if (error instanceof DeploymentConfigurationError) throw error;
    throw new Error('RUHMAYA_DEPLOYMENT_MODULE configuration failed', { cause: error });
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('configureRuhmaya must return a RUHMAYA options object');
  }
  return { ...options, env };
}
