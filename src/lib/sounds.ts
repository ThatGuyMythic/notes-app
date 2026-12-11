// In-app sounds: sending, receiving and tapping buttons. The sounds are made right here
// with the Web Audio API (no sound files to download or license), and someone can use
// their own sound file for sending and receiving. Push notifications can't play these:
// a phone always uses its own notification sound for web apps.

export type SoundName = 'pop' | 'swoosh' | 'chime' | 'bubble' | 'ding' | 'marimba' | 'tick' | 'soft' | 'click' | 'none';
export type SoundEvent = 'send' | 'receive' | 'tap';

export const SOUND_CHOICES: Record<SoundEvent, [SoundName, string][]> = {
  send: [['swoosh', 'Swoosh'], ['pop', 'Pop'], ['bubble', 'Bubble'], ['click', 'Click'], ['none', 'None']],
  receive: [['chime', 'Chime'], ['ding', 'Ding'], ['marimba', 'Marimba'], ['bubble', 'Bubble'], ['pop', 'Pop'], ['none', 'None']],
  tap: [['tick', 'Tick'], ['soft', 'Soft tap'], ['click', 'Click'], ['pop', 'Pop'], ['none', 'None']],
};

export interface SoundPrefs {
  /** Sending and receiving messages. */
  texting: boolean;
  /** Taps on buttons. */
  buttons: boolean;
  send: SoundName | 'custom';
  receive: SoundName | 'custom';
  tap: SoundName;
  /** Your own sound files (small data URLs). */
  customSend?: string | null;
  customReceive?: string | null;
  /** 0–100 */
  volume: number;
}

export const DEFAULT_SOUNDS: SoundPrefs = { texting: true, buttons: true, send: 'swoosh', receive: 'chime', tap: 'tick', volume: 60 };

let ctx: AudioContext | null = null;
let prefs: SoundPrefs = DEFAULT_SOUNDS;
export function setSoundPrefs(p: Partial<SoundPrefs> | undefined) {
  prefs = { ...DEFAULT_SOUNDS, ...(p ?? {}) };
}

function audio(): AudioContext | null {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}
// browsers only allow sound after the first touch or click
if (typeof window !== 'undefined') {
  const unlock = () => {
    audio();
    window.removeEventListener('pointerdown', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
}

/** One note: a tone with a quick attack and a soft fade. */
function tone(a: AudioContext, out: AudioNode, at: number, freq: number, dur: number, gain: number, type: OscillatorType = 'sine', glideTo?: number) {
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, at);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, at + dur);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(out);
  o.start(at);
  o.stop(at + dur + 0.02);
}

function noiseSweep(a: AudioContext, out: AudioNode, at: number, dur: number, from: number, to: number, gain: number) {
  const len = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(from, at);
  f.frequency.exponentialRampToValueAtTime(to, at + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + dur * 0.3);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(f).connect(g).connect(out);
  src.start(at);
}

function synth(name: SoundName, volume: number) {
  const a = audio();
  if (!a || name === 'none') return;
  const out = a.createGain();
  out.gain.value = Math.max(0, Math.min(1, volume / 100)) * 0.9;
  out.connect(a.destination);
  const t = a.currentTime + 0.005;
  switch (name) {
    case 'pop':
      tone(a, out, t, 620, 0.09, 0.5, 'sine', 260);
      break;
    case 'swoosh':
      noiseSweep(a, out, t, 0.22, 600, 4200, 0.35);
      tone(a, out, t + 0.03, 520, 0.12, 0.12, 'sine', 900);
      break;
    case 'bubble':
      tone(a, out, t, 300, 0.11, 0.45, 'sine', 900);
      break;
    case 'chime':
      tone(a, out, t, 880, 0.5, 0.28, 'sine');
      tone(a, out, t + 0.11, 1318.5, 0.6, 0.24, 'sine');
      tone(a, out, t, 1760, 0.3, 0.05, 'sine');
      break;
    case 'ding':
      tone(a, out, t, 1046.5, 0.7, 0.3, 'sine');
      tone(a, out, t, 2093, 0.35, 0.06, 'sine');
      break;
    case 'marimba':
      tone(a, out, t, 523.25, 0.25, 0.4, 'triangle');
      tone(a, out, t + 0.09, 659.25, 0.25, 0.35, 'triangle');
      tone(a, out, t + 0.18, 783.99, 0.35, 0.35, 'triangle');
      break;
    case 'tick':
      tone(a, out, t, 1800, 0.025, 0.18, 'square', 1200);
      break;
    case 'soft':
      tone(a, out, t, 440, 0.05, 0.25, 'sine', 330);
      break;
    case 'click':
      noiseSweep(a, out, t, 0.03, 3000, 1500, 0.4);
      break;
  }
}

const customAudio = new Map<string, HTMLAudioElement>();
function playFile(dataUrl: string, volume: number) {
  let el = customAudio.get(dataUrl);
  if (!el) {
    el = new Audio(dataUrl);
    customAudio.set(dataUrl, el);
  }
  el.volume = Math.max(0, Math.min(1, volume / 100));
  el.currentTime = 0;
  void el.play().catch(() => {});
}

let lastTap = 0;
/** Plays the sound for an event, if that kind of sound is switched on. */
export function playSound(ev: SoundEvent) {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (ev === 'tap') {
    if (!prefs.buttons) return;
    const now = performance.now();
    if (now - lastTap < 40) return;
    lastTap = now;
    return synth(prefs.tap, prefs.volume * 0.7);
  }
  if (!prefs.texting) return;
  const choice = prefs[ev];
  const file = ev === 'send' ? prefs.customSend : prefs.customReceive;
  if (choice === 'custom') {
    if (file) playFile(file, prefs.volume);
    return;
  }
  synth(choice, prefs.volume);
}

/** For the Settings preview buttons: plays a choice even if that kind is switched off. */
export function previewSound(name: SoundName | 'custom', file?: string | null, volume = prefs.volume) {
  if (name === 'custom') {
    if (file) playFile(file, volume);
  } else synth(name, volume);
}

/** Button taps everywhere: any button, or anything acting as one. */
export function installTapSounds() {
  if (typeof document === 'undefined') return;
  document.addEventListener(
    'pointerdown',
    (e) => {
      const el = (e.target as HTMLElement | null)?.closest?.('button, [role="button"], [role="tab"], .folder-tile, .sticky, label.color-pick, .swatch, select, input[type="checkbox"]');
      if (!el || (el as HTMLButtonElement).disabled) return;
      // sending has its own sound
      if (el.classList.contains('send-btn')) return;
      playSound('tap');
    },
    true,
  );
}
