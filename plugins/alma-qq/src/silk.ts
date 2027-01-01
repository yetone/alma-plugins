import { execFile } from 'node:child_process';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { decode, encode, isSilk, isWav } from 'silk-wasm';

const execFileAsync = promisify(execFile);

export const SILK_SAMPLE_RATE = 24000;

export function isSilkAudio(buf: Uint8Array): boolean {
  if (buf.length < 9) return false;
  return isSilk(buf);
}

/**
 * Wrap raw 16-bit mono little-endian PCM bytes in a standard 44-byte WAV header.
 * Allows decoding QQ SILK voice messages into WAV with zero external binaries.
 */
export function pcmToWav(pcm: Uint8Array, sampleRate = SILK_SAMPLE_RATE, channels = 1): Uint8Array {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}

/**
 * Decode QQ SILK v3 audio into a standard WAV buffer (pure WASM, no ffmpeg required).
 */
export async function silkToWav(silkBytes: Uint8Array, sampleRate = SILK_SAMPLE_RATE): Promise<Uint8Array> {
  const res = await decode(silkBytes, sampleRate);
  return pcmToWav(res.data, sampleRate, 1);
}

async function transcodeToPcmWithFfmpeg(inputBytes: Uint8Array, extHint: string, ffmpegPath?: string): Promise<Uint8Array> {
  const tag = `alma-qq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inFile = join(tmpdir(), `${tag}${extHint || '.audio'}`);
  const outFile = join(tmpdir(), `${tag}.pcm`);
  const bin = (ffmpegPath || '').trim() || 'ffmpeg';
  await writeFile(inFile, inputBytes);
  try {
    await execFileAsync(
      bin,
      ['-y', '-loglevel', 'error', '-i', inFile, '-f', 's16le', '-ar', String(SILK_SAMPLE_RATE), '-ac', '1', outFile],
      { timeout: 30_000 },
    );
    return new Uint8Array(await readFile(outFile));
  } catch (err: any) {
    const code = err?.code === 'ENOENT' ? ' (ffmpeg not found in PATH; install ffmpeg or set ffmpegPath in plugin settings)' : '';
    throw new Error(`Audio transcoding failed${code}: ${err?.message || err}`);
  } finally {
    await unlink(inFile).catch(() => {});
    await unlink(outFile).catch(() => {});
  }
}

/**
 * Convert arbitrary audio bytes (SILK / WAV / MP3 / OGG / M4A) into Tencent SILK v3 bytes.
 * - SILK input: returned as-is
 * - WAV input: encoded directly in pure WASM (no ffmpeg required)
 * - Other formats: transcoded to 24kHz mono PCM via ffmpeg, then encoded with silk-wasm
 */
export async function audioToSilk(
  inputBytes: Uint8Array,
  extHint = '.wav',
  ffmpegPath?: string,
): Promise<Uint8Array> {
  if (isSilkAudio(inputBytes)) return inputBytes;
  if (isWav(inputBytes)) {
    const res = await encode(inputBytes, 0);
    return res.data;
  }
  const pcm = await transcodeToPcmWithFfmpeg(inputBytes, extHint, ffmpegPath);
  const res = await encode(pcm, SILK_SAMPLE_RATE);
  return res.data;
}
