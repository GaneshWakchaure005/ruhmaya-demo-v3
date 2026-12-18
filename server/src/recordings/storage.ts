import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, realpath, rename, statfs, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request } from 'express';
import { MongoClient } from 'mongodb';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';
import { missing, Problem } from '../ruhmaya/http.js';
import { Records } from '../ruhmaya/records.js';
import type { RecordBase } from '../ruhmaya/records.js';
import type { ConsentScope } from '../recording-consent/store.js';
import { convertMp4, inspectWebM } from './media.js';

interface Metadata extends RecordBase, ConsentScope {
  ownerId: string; manual: boolean; relativePath: string; size: number; durationMs: number; mimeType: 'video/webm' | 'video/mp4';
  sourceSize?: number; sourceChecksum?: string;
  conversionStatus?: 'pending' | 'failed' | 'complete'; retryAt?: number | null;
  videoCodec?: 'h264'; audioCodec?: 'aac'; width?: number; height?: number;
  checksum: string; startedAt: Date; endedAt: Date; retentionExpiry: Date | null;
  storageStatus: 'publishing' | 'saved' | 'expiring';
}
const unlinkIfPresent = (path: string) => unlink(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
const capacity = () => new Problem(507, 'STORAGE_FULL', 'Private recording storage has insufficient space.');
const tooLarge = () => new Problem(413, 'RECORDING_LIMIT', 'This recording exceeds a configured storage limit.');
const uuidPattern = '[a-f0-9-]{36}';
const partial = new RegExp('^' + uuidPattern + '\\.part$');
const conversionPart = new RegExp('^' + uuidPattern + '\\.mp4\\.part$');
const validName = new RegExp('^' + uuidPattern + '_' + uuidPattern + '\\.(?:webm|mp4)$');
const workspace = fileURLToPath(new URL('../../../', import.meta.url));
export function recordingConfig(env: NodeJS.ProcessEnv) {
  const number = (key: string, fallback: number) => z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(env['RUHMAYA_RECORDING_' + key] || fallback);
  const dir = env.RUHMAYA_RECORDING_DIR || join(homedir(), '.local/share/ruhmaya/recordings');
  if (!isAbsolute(dir) || relative(workspace, dir).split('/')[0] !== '..' || relative(dir, workspace).split('/')[0] !== '..') throw new Error('Choose a private recording directory outside the workspace.');
  return { encoder: env.RUHMAYA_RECORDING_FFMPEG || 'ffmpeg', dir: resolve(dir), maxBytes: number('MAX_BYTES', 512 * 1024 ** 2), total: number('TOTAL_BYTES', 10 * 1024 ** 3),
    reserve: number('FREE_BYTES', 256 * 1024 ** 2), duration: number('MAX_SECONDS', 7200) * 1000,
    retention: env.RUHMAYA_RECORDING_RETENTION_DAYS ? number('RETENTION_DAYS', 1) * 86400000 : null,
    binary: env.RUHMAYA_RECORDING_FFPROBE || undefined };
}
export async function openRecordingStorage(env: NodeJS.ProcessEnv, publicRoots: string[] = []) {
  const uri = env.RUHMAYA_RECORDING_MONGODB_URI;
  if (!uri) return;
  const config = recordingConfig(env);
  for (const root of publicRoots) {
    const dir = await realpath(root).catch(() => resolve(root));
    if (relative(dir, config.dir).split('/')[0] !== '..') throw new Error('Choose a recording directory outside the web roots.');
  }
  const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 4000, maxPoolSize: 4 });
  let storage: RecordingStorage | undefined;
  try {
    const records = new Records(mongo.db(env.RUHMAYA_RECORDING_MONGODB_DATABASE || 'ruhmaya_recordings'));
    const store = storage = new RecordingStorage(config, records);
    await records.ready();
    await storage.initialize();
    const timer = setInterval(() => void store.cleanup().catch(() => logger.error({ event: 'recording_cleanup_failed' })), 60000).unref();
    return { storage, async close() { clearInterval(timer); await store.close(); await mongo.close(); } };
  } catch { await storage?.close(); await mongo.close(); throw new Error('Private recording storage could not be initialized. Check its directory and MongoDB configuration.'); }
}
export class RecordingStorage {
  private table;
  private directory?: FileHandle;
  private worker?: Promise<void>;
  private readonly shutdown = new AbortController();
  private converting?: string;
  private outputBudget = 0;
  private uploadEpoch = 0;
  // Serialize uploads and journal maintenance. One encoder can run alongside an upload.
  private busy = false;
  constructor(readonly config: ReturnType<typeof recordingConfig>, records: Records) {
    this.table = records.table<Metadata>('recordings', [
      { key: { sessionId: 1, checksum: 1 }, unique: true },
      { key: { sessionId: 1, sourceChecksum: 1 }, unique: true, partialFilterExpression: { sourceChecksum: { $type: 'string' } } }
    ]);
  }
  async initialize() {
    await mkdir(this.config.dir, { recursive: true, mode: 0o700 });
    const info = await lstat(this.config.dir);
    if (!info.isDirectory() || await realpath(this.config.dir) !== this.config.dir ||
        info.uid !== process.getuid?.() || (info.mode & 0o077)) throw new Error('Recording directory must be owned by the service and mode 0700.');
    // flock(2) belongs to the shared open-file description. The parent keeps
    // the directory locked after the short-lived helper exits, even across DBs.
    const handle = await open(this.config.dir, 'r');
    try {
      const helper = spawn('flock', ['--nonblock', '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd] });
      if ((await once(helper, 'close'))[0] !== 0) throw new Error('Recording directory is already in use.');
      this.directory = handle;
      await this.cleanup();
    } catch (e) { await handle.close(); this.directory = undefined; throw e; }
  }
  async close() {
    this.shutdown.abort();
    await this.worker;
    await this.directory?.close();
    this.directory = undefined;
  }
  async read(id: string, owner: string) {
    const row = await this.table.get(id);
    if (row?.ownerId !== owner || row.storageStatus !== 'saved' || !validName.test(row.relativePath) ||
        (this.config.retention && row.retentionExpiry && row.retentionExpiry.getTime() <= Date.now())) throw missing();
    return row;
  }
  private async publish(row: Metadata) {
    if (!validName.test(row.relativePath) || !partial.test(row._id + '.part')) throw missing();
    const part = join(this.config.dir, row._id + '.part'), final = join(this.config.dir, row.relativePath);
    try { await link(part, final); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const [a,b] = await Promise.all([lstat(part), lstat(final)]);
      if (!a.isFile() || a.ino !== b.ino || a.dev !== b.dev) throw e;
    }
    await this.directory?.sync();
    await this.table.update(row._id, { storageStatus: 'saved' });
    await unlinkIfPresent(part);
  }
  private async space() {
    const disk = await statfs(this.config.dir);
    let used = 0;
    for (const name of await readdir(this.config.dir)) {
      try { used += (await lstat(join(this.config.dir, name))).size; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return Math.min(this.config.total - used, disk.bavail * disk.bsize - this.config.reserve);
  }

  private startConversions() {
    if (this.worker || this.busy || this.shutdown.signal.aborted) return;
    this.worker = this.convertPending().catch(() => logger.error({ event: 'recording_conversion_worker_failed' }))
      .finally(() => { this.worker = undefined; });
  }

  private async convertPending() {
    while (!this.busy && !this.shutdown.signal.aborted) {
      const [row] = await this.table.list({ storageStatus: 'saved', conversionStatus: 'pending' }, undefined, 1);
      if (!row || this.busy || this.shutdown.signal.aborted) return;
      if (this.config.retention && row.retentionExpiry && row.retentionExpiry.getTime() <= Date.now()) return;
      if (!validName.test(row.relativePath) || row.relativePath !== row.sessionId + '_' + row._id + '.webm') throw missing();
      const source = join(this.config.dir, row.relativePath);
      const name = row.sessionId + '_' + row._id + '.mp4';
      const part = join(this.config.dir, row._id + '.mp4.part');
      const epoch = this.uploadEpoch;
      // Cover the encoder's peak video/audio rates, VBV buffer and container overhead.
      const outputLimit = Math.ceil(row.durationMs * 550 + 2 * 1024 ** 2);
      const budget = Math.min(outputLimit, this.config.maxBytes, await this.space());
      // If an upload started during the capacity check, recalculate after it finishes.
      if (this.busy || this.shutdown.signal.aborted) return;
      if (epoch !== this.uploadEpoch) continue;
      this.converting = row._id;
      this.outputBudget = budget;
      try {
        if (budget <= 0) throw capacity();
        await (await open(part, 'wx', 0o600)).close();
        const media = await convertMp4(source, part, this.config.encoder, budget, this.shutdown.signal, this.config.binary);
        const file = await open(part, 'r');
        const checksum = createHash('sha256');
        let size;
        try {
          size = (await file.stat()).size;
          if (!size || size > budget) throw capacity();
          for await (const chunk of file.createReadStream({ autoClose: false })) checksum.update(chunk);
          await file.sync();
        } finally { await file.close(); }
        await rename(part, join(this.config.dir, name));
        await this.directory!.sync();
        const saved = await this.table.update(row._id, {
          relativePath: name, mimeType: 'video/mp4', size, checksum: checksum.digest('hex'), durationMs: media.durationMs,
          conversionStatus: 'complete', retryAt: null, videoCodec: 'h264', audioCodec: 'aac', width: media.width, height: media.height
        }, { relativePath: row.relativePath, storageStatus: 'saved' });
        if (saved) await unlinkIfPresent(source);
      } catch {
        if (this.shutdown.signal.aborted) return;
        // A write acknowledgement can be lost. Never roll a committed MP4 back to WebM.
        await this.table.update(row._id, { conversionStatus: 'failed', retryAt: Date.now() + 600000 },
          { relativePath: row.relativePath, storageStatus: 'saved' });
        logger.warn({ event: 'recording_mp4_conversion_failed' });
      } finally {
        try { await unlinkIfPresent(part); }
        finally { this.outputBudget = 0; this.converting = undefined; }
      }
    }
  }

  async cleanup() {
    if (this.busy) return;
    this.busy = true;
    try {
      // Recover a crash between the database journal and the atomic hard link.
      for (const name of await readdir(this.config.dir)) {
        if (conversionPart.test(name)) {
          if (name !== this.converting + '.mp4.part') await unlinkIfPresent(join(this.config.dir, name));
          continue;
        }
        if (!partial.test(name)) continue;
        const row = await this.table.get(name.slice(0, -5));
        if (row?.storageStatus === 'publishing') await this.publish(row);
        else await unlinkIfPresent(join(this.config.dir, name));
      }
      for (const name of await readdir(this.config.dir)) {
        if (!validName.test(name)) continue;
        const id = name.slice(37, name.lastIndexOf('.'));
        if (id === this.converting) continue;
        const row = await this.table.get(id);
        // Reconcile a crash on either side of the MP4 metadata switch.
        if (row?.storageStatus === 'saved' && row.conversionStatus && validName.test(row.relativePath) && row.relativePath !== name &&
            name.startsWith(row.sessionId + '_' + row._id + '.')) {
          const current = await lstat(join(this.config.dir, row.relativePath)).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          if (current?.isFile() && current.size === row.size) await unlinkIfPresent(join(this.config.dir, name));
        }
        if (row?.conversionStatus === 'failed' && row.relativePath === name && (row.retryAt ?? 0) <= Date.now()) {
          await this.table.update(id, { conversionStatus: 'pending' });
        }
        if (this.config.retention && row?.relativePath === name && row.retentionExpiry && row.retentionExpiry.getTime() <= Date.now()) {
          await this.table.update(id, { storageStatus: 'expiring' });
        }
      }
      if (!this.config.retention) return;
      for (const row of await this.table.list({ storageStatus: 'expiring' })) {
        if (validName.test(row.relativePath)) {
          await unlinkIfPresent(join(this.config.dir, row.relativePath));
          if (row.conversionStatus) {
            const otherFormat = row.relativePath.endsWith('.mp4') ? '.webm' : '.mp4';
            await unlinkIfPresent(join(this.config.dir, row.relativePath.replace(/\.(webm|mp4)$/, otherFormat)));
          }
          await this.table.remove(row._id);
        }
      }
    } finally { this.busy = false; this.startConversions(); }
  }
  async save(req: Request, id: string, scope: ConsentScope, owner: string, start: number, end: number, manual: boolean, verify: () => Promise<void>) {
    const size = Number(req.get('content-length'));
    const durationMs = Number(req.get('x-recording-duration-ms'));
    if (!req.is('video/webm') || !Number.isSafeInteger(size) || size <= 0) throw new Problem(400, 'UPLOAD', 'A WebM file with a known length is required.');
    if (size > this.config.maxBytes || !(durationMs > 0 && Number.isSafeInteger(durationMs)) ||
        durationMs > this.config.duration + 1000 || durationMs > end - start + 1000) throw tooLarge();
    if (this.busy) throw new Problem(503, 'STORAGE_BUSY', 'Storage is busy. Retry the upload.');
    this.busy = true;
    this.uploadEpoch++;
    const part = join(this.config.dir, id + '.part');
    const timeout = setTimeout(() => req.destroy(), 300000).unref();
    let removePart = false;
    try {
      const prior = await this.table.get(id);
      if (prior) {
        if (prior.ownerId === owner && prior.storageStatus === 'saved' && (prior.sourceSize ?? prior.size) === size) {
          const hash = createHash('sha256');
          for await (const chunk of req) hash.update(chunk);
          if (hash.digest('hex') === (prior.sourceChecksum ?? prior.checksum)) return prior;
        }
        throw new Problem(409, 'DUPLICATE', 'This recording has already been submitted.');
      }
      if (size + Math.max(0, this.outputBudget) > await this.space()) throw capacity();
      const file = await open(part, 'wx', 0o600);
      removePart = true;
      const hash = createHash('sha256');
      let count = 0;
      try {
        for await (const chunk of req) {
          count += chunk.length;
          if (count > size) throw tooLarge();
          await file.writeFile(chunk);
          hash.update(chunk);
        }
        if (count !== size) throw new Problem(400, 'INCOMPLETE', 'The upload was interrupted.');
        await file.sync();
      } finally { await file.close(); }
      const media = await inspectWebM(part, this.config.binary);
      if (media.durationMs > this.config.duration + 150 || media.durationMs > end - start + 1000 ||
          Math.abs(media.durationMs - durationMs) > Math.max(2000, durationMs * 0.02)) throw tooLarge();
      await verify();
      const sourceChecksum = hash.digest('hex');
      const row: Metadata = { ...scope, manual, _id: id, createdAt: Date.now(), ownerId: owner, relativePath: scope.sessionId + '_' + id + '.webm',
        startedAt: new Date(end - media.durationMs), endedAt: new Date(end), durationMs: media.durationMs, size, mimeType: 'video/webm',
        checksum: sourceChecksum, sourceChecksum, sourceSize: size, conversionStatus: 'pending', storageStatus: 'publishing', retentionExpiry: this.config.retention ? new Date(end + this.config.retention) : null };
      // An ambiguous Mongo write can have committed. Leave its synced part
      // for journal reconciliation instead of deleting a possibly valid take.
      await this.directory?.sync();
      removePart = false;
      if (!await this.table.insert(row)) {
        removePart = true;
        throw new Problem(409, 'DUPLICATE', 'This recording has already been submitted.');
      }
      await this.publish(row);
      return { ...row, storageStatus: 'saved' };
    } catch (e) {
      if (['ENOSPC','EDQUOT'].includes((e as NodeJS.ErrnoException).code || '')) throw capacity();
      throw e;
    } finally {
      clearTimeout(timeout);
      try { if (removePart) await unlinkIfPresent(part); }
      finally { this.busy = false; this.startConversions(); }
    }
  }
}
