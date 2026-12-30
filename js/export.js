// Exportación a MP4 cuadro por cuadro (WebCodecs + mp4-muxer). No graba la pantalla:
// cada cuadro se renderiza y codifica exactamente, a 30 fps, sin importar la velocidad del equipo.

import { Muxer, ArrayBufferTarget } from '../vendor/mp4-muxer.js';
import { W, H, FPS } from './plan.js';

async function pickVideoConfig() {
  const base = { width: W, height: H, framerate: FPS, bitrate: 14_000_000, latencyMode: 'quality' };
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42002a', 'avc1.42E028']) {
    for (const hardwareAcceleration of ['no-preference', 'prefer-software']) {
      const cfg = { ...base, codec, hardwareAcceleration, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch { /* siguiente */ }
    }
  }
  return null;
}

async function pickAudioConfig(sampleRate) {
  if (typeof AudioEncoder === 'undefined') return null;
  for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
    const cfg = { codec, sampleRate, numberOfChannels: 2, bitrate: 192_000 };
    try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) return { cfg, mux }; } catch { /* siguiente */ }
  }
  return null;
}

export const canExport = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

/**
 * @param drawFrame (t) => HTMLCanvasElement con el cuadro compuesto
 * @param audioBuffer AudioBuffer opcional
 */
export async function exportMP4({ frames, drawFrame, audioBuffer, onProgress = () => {}, signal }) {
  if (!canExport()) throw new Error('Este navegador no puede codificar video (WebCodecs). Usa Chrome o Edge recientes.');
  const vcfg = await pickVideoConfig();
  if (!vcfg) throw new Error('El navegador no ofrece un codificador H.264 para 1080×1920.');
  const acfg = audioBuffer ? await pickAudioConfig(audioBuffer.sampleRate) : null;

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width: W, height: H, frameRate: FPS },
    audio: acfg ? { codec: acfg.mux, numberOfChannels: 2, sampleRate: audioBuffer.sampleRate } : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let error = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { error = e; },
  });
  venc.configure(vcfg);

  for (let i = 0; i < frames; i++) {
    if (signal && signal.aborted) { venc.close(); throw new DOMException('Cancelado', 'AbortError'); }
    if (error) throw error;
    const canvas = drawFrame(i / FPS);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
    venc.encode(frame, { keyFrame: i % 60 === 0 });
    frame.close();
    while (venc.encodeQueueSize > 3) await new Promise((r) => setTimeout(r, 2));
    if (i % 5 === 0) { onProgress(i / frames, 'video'); await new Promise((r) => setTimeout(r, 0)); }
  }
  await venc.flush();
  venc.close();
  if (error) throw error;

  if (acfg) {
    onProgress(1, 'audio');
    const aenc = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (e) => { error = e; },
    });
    aenc.configure(acfg.cfg);
    const sr = audioBuffer.sampleRate, total = Math.min(audioBuffer.length, Math.round((frames / FPS) * sr));
    const L = audioBuffer.getChannelData(0), R = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : L;
    const CH = 4800;
    for (let o = 0; o < total; o += CH) {
      const n = Math.min(CH, total - o);
      const data = new Float32Array(n * 2);
      data.set(L.subarray(o, o + n), 0);
      data.set(R.subarray(o, o + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((o / sr) * 1e6), data });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
    if (error) throw error;
  }

  muxer.finalize();
  return {
    blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }),
    videoCodec: vcfg.codec,
    audioCodec: acfg ? acfg.mux : null,
  };
}
