// Short takes stay below a fixed memory budget. Larger takes spill once to
// origin-private disk and are uploaded/downloaded through a File snapshot.
const memoryLimit = 256 * 1024;
const queueLimit = 8 * 1024 * 1024;
const directory = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('ruhmaya-recorder', { create: true });
const prefix = 'take-';
export async function cleanOldSpools() {
  if (!navigator.storage?.getDirectory) return;
  const dir = await directory();
  for await (const [name] of (dir as FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, unknown]> }).entries()) {
    const match = /^(take-\d+-[a-f0-9-]+)(?:\.\d+)?(?:\.crswap)?$/.exec(name);
    if (match) {
      // Other open recorder tabs hold a lock as long as the file is in use.
      await navigator.locks.request(match[1], { ifAvailable: true }, async lock => { if (lock) await dir.removeEntry(name); });
    }
  }
}
export class RecordingSpool {
  private small: Blob[] = [];
  private pending = Promise.resolve();
  private queued = 0;
  private handle?: FileSystemFileHandle;
  private writer?: FileSystemWritableFileStream;
  private dir?: FileSystemDirectoryHandle;
  private unlock?: () => void;
  private name = prefix + Date.now() + '-' + crypto.randomUUID();
  private failed = false;
  size = 0;
  append(chunk: Blob, limit: number, onFailure: () => void) {
    this.size += chunk.size;
    if (this.size > limit || this.queued + chunk.size > queueLimit) { this.failed = true; onFailure(); return; }
    if (this.size <= memoryLimit) { this.small.push(chunk); return; }
    this.queued += chunk.size;
    this.pending = this.pending.then(async () => {
      if (this.failed) return;
      if (!this.writer) {
        this.dir = await directory();
        await new Promise<void>((ready, reject) => {
          void navigator.locks.request(this.name, () => new Promise<void>(release => { this.unlock = release; ready(); })).catch(reject);
        });
        this.handle = await this.dir.getFileHandle(this.name, { create: true });
        this.writer = await this.handle.createWritable();
        for (const blob of this.small) await this.writer.write(blob);
        this.small = [];
      }
      await this.writer.write(chunk);
    }).catch(() => { this.failed = true; onFailure(); }).finally(() => { this.queued -= chunk.size; });
  }
  async file(type: string) {
    await this.pending;
    if (this.failed) throw new Error('Browser recording storage is full or unavailable.');
    if (!this.writer || !this.handle) return new Blob(this.small, { type });
    await this.writer.close();
    this.writer = undefined;
    const file = await this.handle.getFile();
    return file.slice(0, file.size, type);
  }
  async dispose() {
    this.failed = true;
    await this.pending;
    this.small = [];
    try {
      await this.writer?.abort().catch(() => {});
      if (this.handle) await this.dir?.removeEntry(this.name);
    } finally { this.unlock?.(); }
  }
}
