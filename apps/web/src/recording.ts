// Recording a short call from the microphone and turning it into a small, clean WAV clip:
// mono, 24 kHz, silence trimmed from both ends, loudness evened out.

export const MAX_SECONDS = 3;
const RATE = 24000;

export interface Recorder {
  stop(): void;
  /** Resolves with the finished clip when recording stops (by stop() or after MAX_SECONDS). */
  done: Promise<Blob>;
  /** Microphone level, 0..1, for a live meter. */
  level(): number;
}

export async function startRecording(): Promise<Recorder> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser can’t record audio.');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    throw new Error('Microphone access was blocked. Allow it in the browser’s address bar and try again.');
  }
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  const rec = new MediaRecorder(stream);
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const done = new Promise<Blob>((resolve, reject) => {
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      try {
        const blob = new Blob(parts, { type: rec.mimeType });
        resolve(await toCleanWav(blob, ctx));
      } catch (e) {
        reject(e);
      } finally {
        void ctx.close();
      }
    };
  });
  rec.start();
  const timer = setTimeout(() => rec.state === 'recording' && rec.stop(), MAX_SECONDS * 1000);
  return {
    stop() { clearTimeout(timer); if (rec.state === 'recording') rec.stop(); },
    done,
    level() {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      return Math.min(1, peak * 1.6);
    },
  };
}

export async function toCleanWav(blob: Blob, ctx: AudioContext): Promise<Blob> {
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  // Mix down and resample in one go.
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * RATE), RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  let x = (await off.startRendering()).getChannelData(0);

  // Trim silence: keep from a little before the first loud bit to a little after the last.
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (peak < 0.02) throw new Error('Didn’t catch that — speak a little louder or closer to the mic.');
  const gate = peak * 0.08;
  let a = 0, b = x.length - 1;
  while (a < x.length && Math.abs(x[a]) < gate) a++;
  while (b > a && Math.abs(x[b]) < gate) b--;
  const pad = Math.round(0.06 * RATE);
  x = x.slice(Math.max(0, a - pad), Math.min(x.length, b + pad));

  // Even out loudness (peak to about -1 dBFS) and fade the edges to avoid clicks.
  const gain = 0.89 / peak;
  const fade = Math.min(Math.round(0.01 * RATE), Math.floor(x.length / 2));
  for (let i = 0; i < x.length; i++) {
    let g = gain;
    if (i < fade) g *= i / fade;
    if (i >= x.length - fade) g *= (x.length - 1 - i) / fade;
    x[i] = Math.max(-1, Math.min(1, x[i] * g));
  }
  return encodeWav(x, RATE);
}

function encodeWav(samples: Float32Array, rate: number): Blob {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); data.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  str(36, 'data'); data.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) data.setInt16(44 + i * 2, Math.round(samples[i] * 32767), true);
  return new Blob([data.buffer], { type: 'audio/wav' });
}
