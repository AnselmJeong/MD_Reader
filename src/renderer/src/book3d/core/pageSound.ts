// The sounds of paper, made from noise as they are needed: there are no recordings to load.

let context: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let enabled = true;

export function setPageSoundEnabled(value: boolean): void {
  enabled = value;
}

function ready(): AudioContext | null {
  if (!enabled || typeof AudioContext === 'undefined') return null;
  try {
    context ??= new AudioContext();
    if (!noise) {
      noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    return context;
  } catch {
    return null; // no sound device
  }
}

/** Noise through a band that glides from one pitch to another, swelling and dying away. */
function rustle(audio: AudioContext, start: number, length: number, from: number, to: number, gain: number, width = 0.7): void {
  const source = audio.createBufferSource();
  source.buffer = noise;
  const band = audio.createBiquadFilter();
  band.type = 'bandpass';
  band.Q.value = width;
  band.frequency.setValueAtTime(from, start);
  band.frequency.exponentialRampToValueAtTime(to, start + length);
  const level = audio.createGain();
  level.gain.setValueAtTime(0.0001, start);
  level.gain.exponentialRampToValueAtTime(gain, start + length * 0.3);
  level.gain.exponentialRampToValueAtTime(0.0001, start + length);
  source.connect(band).connect(level).connect(audio.destination);
  source.start(start, Math.random() * 1.2, length + 0.02);
}

/** A leaf lifts and sweeps over. `strength` is lower for leaves that turn together. */
export function playPageTurn(strength = 1): void {
  const audio = ready();
  if (!audio) return;
  const now = audio.currentTime;
  const pitch = 0.9 + Math.random() * 0.2;
  rustle(audio, now, 0.12, 2600 * pitch, 5800 * pitch, 0.028 * strength, 0.6);
  rustle(audio, now + 0.05, 0.34, 900 * pitch, 2300 * pitch, 0.05 * strength);
  for (let i = 0; i < 3; i++) rustle(audio, now + 0.08 + i * 0.05 + Math.random() * 0.03, 0.04, 3600, 5400, 0.016 * strength);
}

/** It comes to rest on the other pages. */
export function playPageLanding(strength = 1): void {
  const audio = ready();
  if (!audio) return;
  rustle(audio, audio.currentTime, 0.15, 620 + Math.random() * 140, 220, 0.07 * strength);
}

/** The cover comes down on the desk. */
export function playCoverLanding(): void {
  const audio = ready();
  if (!audio) return;
  rustle(audio, audio.currentTime, 0.26, 240, 85, 0.22, 1.2);
}
