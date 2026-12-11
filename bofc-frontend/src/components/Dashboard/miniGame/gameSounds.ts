// Keepy-Uppy sound effects, made with the Web Audio API: no sound files to download.
// The browser only lets a page play sound after a user gesture, so the AudioContext is made on the
// first tap. The player can mute; the choice is remembered on this device.

const MUTED_KEY = "bofc.miniGame.muted";

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;

export function isMuted(): boolean {
  return localStorage.getItem(MUTED_KEY) === "1";
}

export function setMuted(muted: boolean) {
  localStorage.setItem(MUTED_KEY, muted ? "1" : "0");
}

function audio(): AudioContext | null {
  if (isMuted()) return null;
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function noiseBuffer(ac: AudioContext): AudioBuffer {
  if (!noise) {
    noise = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.2), ac.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return noise;
}

function tone(ac: AudioContext, type: OscillatorType, from: number, to: number, start: number, length: number, gain: number) {
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(to, start + length);
  amp.gain.setValueAtTime(gain, start);
  amp.gain.exponentialRampToValueAtTime(0.001, start + length);
  osc.connect(amp).connect(ac.destination);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

/** A boot hitting the ball: a low thump plus a short slap of noise. Perfect touches also ping. */
export function playKick(perfect: boolean) {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  tone(ac, "sine", 180, 55, now, 0.14, 0.7);

  const slap = ac.createBufferSource();
  slap.buffer = noiseBuffer(ac);
  const filter = ac.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 1800;
  const amp = ac.createGain();
  amp.gain.setValueAtTime(0.35, now);
  amp.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
  slap.connect(filter).connect(amp).connect(ac.destination);
  slap.start(now);
  slap.stop(now + 0.06);

  if (perfect) tone(ac, "triangle", 1320, 1760, now + 0.02, 0.12, 0.12);
}

/** Picking up a star: two quick rising notes. */
export function playStar() {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  tone(ac, "triangle", 988, 988, now, 0.08, 0.15);
  tone(ac, "triangle", 1319, 1319, now + 0.07, 0.14, 0.15);
}

/** The script item is hit: a quick rising computer chirp. */
export function playScript() {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  [523, 784, 1047, 1568].forEach((f, i) => tone(ac, "square", f, f, now + i * 0.06, 0.07, 0.08));
}

/** The ball hits the ground: a falling "wah-wah-wah-waaah". */
export function playGameOver() {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  const notes = [392, 370, 349, 330];
  notes.forEach((f, i) => {
    const last = i === notes.length - 1;
    tone(ac, "triangle", f, last ? f * 0.85 : f * 0.97, now + i * 0.28, last ? 0.7 : 0.24, 0.22);
  });
}
