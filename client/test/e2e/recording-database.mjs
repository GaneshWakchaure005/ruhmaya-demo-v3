// Use a fresh local process and directory. Never load a developer's database URI.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MongoClient } from 'mongodb';

export async function disposableMongo(replica = false) {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const dir = await mkdtemp(join(tmpdir(), 'ruhmaya-recorder-db-'));
  const processHandle = spawn(process.env.RUHMAYA_TEST_MONGOD || 'mongod', [
    '--bind_ip', '127.0.0.1', '--port', String(port), '--dbpath', dir, '--wiredTigerCacheSizeGB', '0.25',
    '--setParameter', 'diagnosticDataCollectionEnabled=false', ...(replica ? ['--replSet', 'recordertest'] : [])
  ], { stdio: 'ignore' });
  const exit = once(processHandle, 'exit');
  const uri = 'mongodb://127.0.0.1:' + port;
  const client = new MongoClient(uri + '/?directConnection=true', { serverSelectionTimeoutMS: 12000 });
  async function close() {
    await client.close();
    if (processHandle.pid) processHandle.kill('SIGTERM');
    await exit.catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
  try {
    await Promise.race([client.connect(), exit.then(() => { throw Error('Disposable mongod exited before startup'); })]);
    if (replica) {
      const admin = client.db('admin');
      await admin.command({ replSetInitiate: { _id: 'recordertest', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
      for (let i = 0; i < 100; i++) {
        if ((await admin.command({ hello: 1 })).isWritablePrimary) return { client, uri, close };
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error('Disposable replica set did not elect a primary');
    }
    return { client, uri, close };
  } catch (e) { await close(); throw e; }
}
