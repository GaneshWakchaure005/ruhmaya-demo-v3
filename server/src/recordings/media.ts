import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Problem } from '../ruhmaya/http.js';

export const inspectWebM = (path: string, binary?: string) => inspectRecording(path, 'webm', binary);
export const inspectMp4 = (path: string, binary?: string) => inspectRecording(path, 'mp4', binary);

// Chromium's live WebM often omits duration and seek cues. Measure the packet
// timeline directly without decoding frames or buffering probe output.
async function inspectRecording(path: string, format: 'webm' | 'mp4', binary?: string) {
  const mp4 = format === 'mp4';
  const invalid = () => new Problem(422, mp4 ? 'INVALID_MP4' : 'INVALID_WEBM', mp4 ? 'The converted MP4 is invalid or incomplete.' : 'The uploaded WebM is invalid or incomplete.');
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(128);
    await file.read(header);
    if (mp4 ? header.toString('ascii', 4, 8) !== 'ftyp' : header.readUInt32BE() !== 0x1a45dfa3 || !header.includes(Buffer.from('4282847765626d', 'hex'))) throw invalid();
  } finally { await file.close(); }
  const child = spawn(binary ?? (await import('@ffprobe-installer/ffprobe')).default.path, ['-v', 'error', '-max_alloc', '33554432', '-protocol_whitelist', 'file',
    '-f', mp4 ? 'mov' : 'matroska', '-threads', '1', '-show_entries',
    'packet=stream_index,pts_time,duration_time,size:stream=index,codec_type,codec_name,width,height,pix_fmt:format=duration',
    '-of', 'compact', path], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'close');
  // Observe launch failures immediately even while stdout is still draining.
  void exit.catch(() => {});
  let diagnostic = false;
  child.stderr.on('data', () => { diagnostic = true; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 90000).unref();
  try {
    const packets = new Map<number, { count: number; bytes: number; first: number; last: number }>();
    const streams: Record<string, string>[] = [];
    let first = Infinity, last = -Infinity, containerSeconds = NaN;
    for await (const line of createInterface({ input: child.stdout })) {
      const [kind, ...fields] = line.split('|');
      const data = Object.fromEntries(fields.map(value => value.split('=')));
      if (kind === 'format') containerSeconds = Number(data.duration);
      if (kind === 'stream') {
        if (streams.length >= 2) throw invalid();
        streams.push(data);
      }
      if (kind === 'packet') {
        const index = Number(data.stream_index), timestamp = Number(data.pts_time), bytes = Number(data.size);
        if (![0,1].includes(index) || !Number.isFinite(timestamp) || !(bytes > 0)) throw invalid();
        const track = packets.get(index) ?? { count: 0, bytes: 0, first: Infinity, last: -Infinity };
        track.count++;
        track.bytes += bytes;
        packets.set(index, track);
        track.first = Math.min(track.first, timestamp);
        track.last = Math.max(track.last, timestamp + (Number(data.duration_time) || 0));
        first = Math.min(first, timestamp);
        last = Math.max(last, timestamp + (Number(data.duration_time) || 0));
      }
    }
    if ((await exit)[0] !== 0 || diagnostic) throw invalid();
    const video = streams.find(s => s.codec_type === 'video'), audio = streams.find(s => s.codec_type === 'audio');
    const videoPackets = packets.get(Number(video?.index)), audioPackets = packets.get(Number(audio?.index));
    if (streams.length !== 2 || !video || (mp4 ? video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' : !['vp8','vp9'].includes(video.codec_name)) || audio?.codec_name !== (mp4 ? 'aac' : 'opus') ||
        !videoPackets || !audioPackets || !(Number(video.width) > 0 && Number(video.height) > 0 && last > first)) throw invalid();
    const seconds = mp4 ? containerSeconds : last - first;
    if (!(Number.isFinite(seconds) && seconds > 0)) throw invalid();
    return { frames: videoPackets.count, width: Number(video.width), height: Number(video.height), codec: video.codec_name, durationMs: Math.round(seconds * 1000),
      videoMs: (videoPackets.last - videoPackets.first) * 1000, audioMs: (audioPackets.last - audioPackets.first) * 1000,
      fps: videoPackets.count / seconds, videoBps: 8 * videoPackets.bytes / seconds, audioBps: 8 * audioPackets.bytes / seconds };
  } catch { throw invalid(); }
  finally { clearTimeout(timer); child.kill(); }
}

// prlimit bounds even the fast-start rewrite. No remote input, shell, or inherited stdin.
export async function convertMp4(source: string, output: string, encoder: string, byteLimit: number, signal: AbortSignal, binary?: string) {
  const input = await inspectWebM(source, binary);
  if (input.width > 3840 || input.height > 2160 || input.fps > 65) throw new Error('Input exceeds encoder limits.');
  const width = Math.ceil(input.width / 2) * 2, height = Math.ceil(input.height / 2) * 2;
  const peakBps = Math.round(Math.min(4000000, Math.max(384000, input.videoBps * 1.6)));
  const child = spawn('prlimit', ['--fsize=' + byteLimit, '--as=2147483648', '--core=0', '--cpu=7200', '--', 'nice', '-n', '10', encoder, '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-xerror', '-max_alloc', '134217728', '-protocol_whitelist', 'file', '-threads', '2', '-f', 'matroska', '-i', source,
    '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-filter_threads', '1',
    '-vf', 'pad=' + width + ':' + height, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-threads:v', '2', '-preset', 'veryfast',
    '-enc_time_base:v', '1:1000', '-crf', '22', '-maxrate', String(peakBps), '-bufsize', String(peakBps * 2), '-fps_mode', 'vfr', '-c:a', 'aac', '-threads:a', '1', '-b:a', '128k',
    '-movflags', '+faststart', '-f', 'mp4', '-y', output], { stdio: 'ignore', env: { PATH: process.env.PATH, LC_ALL: 'C' }, signal, killSignal: 'SIGKILL' });
  const timer = setTimeout(() => child.kill('SIGKILL'), Math.min(7200000, Math.max(60000, input.durationMs * 2))).unref();
  try {
    if ((await once(child, 'close'))[0] !== 0) throw new Error('MP4 encoding failed.');
  } finally { clearTimeout(timer); }
  const result = await inspectMp4(output, binary);
  const tolerance = 250 + 1000 / Math.max(input.fps, 1);
  if (result.width !== width || result.height !== height || result.frames !== input.frames || Math.abs(input.videoMs - result.videoMs) > tolerance ||
      Math.abs(input.audioMs - result.audioMs) > 250 || Math.abs(input.durationMs - result.durationMs) > tolerance) {
    throw new Error('MP4 validation failed.');
  }
  return result;
}
