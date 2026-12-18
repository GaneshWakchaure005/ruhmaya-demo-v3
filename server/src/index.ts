import { NodeSDK } from '@opentelemetry/sdk-node';
import { createRuhmayaApp, loadRuhmayaServerConfig } from './ruhmaya/app.js';
import { loadRuhmayaDeployment } from './ruhmaya/deployment.js';
import { logger } from './brainer/observe.js';

const telemetry = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? new NodeSDK({ serviceName: 'brainer-management' }) : undefined;
telemetry?.start();
try {
  loadRuhmayaServerConfig(process.env);
  const hostApp = await createRuhmayaApp(await loadRuhmayaDeployment(process.env));
  try {
    const port = Number(process.env.BRAINER_PORT ?? process.env.PORT ?? 3000);
    const host = process.env.BRAINER_HOST ?? process.env.HOST ?? '127.0.0.1';
    const server = hostApp.app.listen(port, host, () => {
      const address = server.address();
      logger.info({ event: 'ruhmaya_listening', host, port: typeof address === 'object' ? address?.port : port });
    });
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      await new Promise<void>(resolve => {
        const deadline = setTimeout(() => { server.closeAllConnections(); resolve(); }, 5000).unref();
        server.close(() => { clearTimeout(deadline); resolve(); });
      });
      try {
        await hostApp.close();
      } finally {
        await telemetry?.shutdown();
      }
    };
    const stop = () => void shutdown().catch(() => {
      logger.error({ event: 'ruhmaya_shutdown_failed' });
      process.exitCode = 1;
    });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    server.once('error', () => {
      logger.error({ event: 'ruhmaya_listen_failed' });
      process.exitCode = 1;
      stop();
    });
  } catch (error) {
    await hostApp.close();
    throw error;
  }
} catch (error) {
  logger.error({ event: 'ruhmaya_start_failed', reason: error instanceof Error && /^[A-Za-z0-9 _-]{1,150}$/.test(error.message) ? error.message : 'Check runtime settings and connectivity' });
  await telemetry?.shutdown();
  process.exitCode = 1;
}
