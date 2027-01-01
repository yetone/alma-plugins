import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import test from 'node:test';
import { buildQQConnectUrl, decryptBindSecret } from '../src/qr-bind.ts';
import { inferAttachmentKind, normalizeUrl, splitReply } from '../src/qq-api.ts';
import { audioToSilk, isSilkAudio, pcmToWav, silkToWav } from '../src/silk.ts';

test('AES-256-GCM decryptBindSecret round-trip', () => {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const secret = 'qq_bot_super_secret_123456';

  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([iv, enc, tag]).toString('base64');

  assert.equal(decryptBindSecret(combined, key.toString('base64')), secret);
  assert.match(buildQQConnectUrl('task_abc'), /task_id=task_abc/);
});

test('pure WASM WAV <-> SILK v3 round-trip without ffmpeg or Python', async () => {
  // Synthesize 0.25s 440Hz mono 16-bit PCM @ 24kHz
  const sampleRate = 24000;
  const totalSamples = sampleRate / 4;
  const pcm = Buffer.alloc(totalSamples * 2);
  for (let i = 0; i < totalSamples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000);
    pcm.writeInt16LE(val, i * 2);
  }
  const wav = pcmToWav(pcm, sampleRate, 1);
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString('ascii'), 'RIFF');

  const silk = await audioToSilk(wav, '.wav');
  assert.equal(isSilkAudio(silk), true);
  assert.ok(silk.byteLength > 20);

  const decodedWav = await silkToWav(silk, sampleRate);
  assert.equal(Buffer.from(decodedWav.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.ok(decodedWav.byteLength > 44);
});

test('splitReply respects QQ passive reply bubble cap', () => {
  const input = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].join('\n\n');
  const bubbles = splitReply(input, 4);
  assert.equal(bubbles.length, 4);
  assert.deepEqual(bubbles.slice(0, 3), ['p1', 'p2', 'p3']);
  assert.equal(bubbles[3], 'p4\np5\np6');
});

test('normalizeUrl and inferAttachmentKind handle QQ CDN fields', () => {
  assert.equal(normalizeUrl('//multimedia.nt.qq.com.cn/a.png'), 'https://multimedia.nt.qq.com.cn/a.png');
  assert.equal(inferAttachmentKind('image/jpeg', 'pic.jpg'), 'image');
  assert.equal(inferAttachmentKind('application/octet-stream', 'voice.silk'), 'voice');
  assert.equal(inferAttachmentKind('video/mp4', 'clip.mp4'), 'video');
  assert.equal(inferAttachmentKind('application/pdf', 'report.pdf'), 'file');
});
