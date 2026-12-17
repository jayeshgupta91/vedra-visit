/**
 * @file lib/sound.ts
 * @module web/lib
 *
 * Sounds generated with the Web Audio API, so the app needs no audio files (nothing to cache,
 * nothing to license). Two uses:
 *   - `playTone('success' | 'error')`: a short confirmation beep + vibration (check-out scan, approval).
 *   - `createRinger()`: a looping two-tone "phone ring" for the host's approval overlay, with
 *     vibration where the device supports it.
 *
 * Browser autoplay policy: an AudioContext starts suspended until the user taps the page. The host
 * area asks for one tap ("Enable alerts") and calls `unlockAudio()`; after a reload the first
 * tap anywhere unlocks it again (see ApprovalRinger). `isAudioUnlocked()` tells the UI whether a
 * ring would actually be heard.
 */
let ctx: AudioContext | null = null;

function context(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  ctx ??= new Ctor();
  return ctx;
}

/** Creates/resumes the audio context. Must be called from a user gesture. @returns true when running. */
export async function unlockAudio(): Promise<boolean> {
  const c = context();
  if (!c) return false;
  if (c.state === 'suspended') {
    try {
      await c.resume();
    } catch {
      return false;
    }
  }
  return c.state === 'running';
}

/** Is the audio context allowed to make sound right now? */
export function isAudioUnlocked(): boolean {
  return ctx?.state === 'running';
}

function beep(c: AudioContext, freq: number, start: number, duration: number, gain = 0.25): void {
  const osc = c.createOscillator();
  const amp = c.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  // Short attack/release avoids clicks.
  amp.gain.setValueAtTime(0, start);
  amp.gain.linearRampToValueAtTime(gain, start + 0.02);
  amp.gain.linearRampToValueAtTime(0, start + duration);
  osc.connect(amp).connect(c.destination);
  osc.start(start);
  osc.stop(start + duration + 0.05);
}

/** A short confirmation (rising two notes) or error (low double buzz) beep, with a vibration. */
export function playTone(kind: 'success' | 'error'): void {
  const c = context();
  if (c && c.state === 'running') {
    const now = c.currentTime;
    if (kind === 'success') {
      beep(c, 880, now, 0.12);
      beep(c, 1320, now + 0.14, 0.18);
    } else {
      beep(c, 220, now, 0.18);
      beep(c, 220, now + 0.24, 0.18);
    }
  }
  navigator.vibrate?.(kind === 'success' ? 80 : [120, 60, 120]);
}

/** Handle of a running ring. */
export interface Ringer {
  /** Stops the sound and the vibration. */
  stop: () => void;
}

/**
 * Starts a looping ring (two alternating tones every 1.4 s) and vibrates in the same rhythm.
 * Silent (but still vibrating) if the audio context is not unlocked.
 */
export function createRinger(): Ringer {
  const c = context();
  const pulse = () => {
    if (c && c.state === 'running') {
      const now = c.currentTime;
      beep(c, 784, now, 0.25, 0.3);
      beep(c, 988, now + 0.3, 0.25, 0.3);
      beep(c, 784, now + 0.6, 0.25, 0.3);
    }
    navigator.vibrate?.([300, 150, 300, 150, 300]);
  };
  pulse();
  const id = setInterval(pulse, 1400);
  return {
    stop: () => {
      clearInterval(id);
      navigator.vibrate?.(0);
    },
  };
}
