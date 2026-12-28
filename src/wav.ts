import { toFile } from './core/output.js';

const HEADER_BYTES = 44;

/**
 * Decodes a recording into samples between -1 and 1 at this rate, with several channels mixed into one.
 * Speech models that run in the browser take this, most of them at 16,000 samples a second.
 *
 * Rejects if the browser cannot decode the recording or finds no sound in it. The whole recording is held in memory.
 */
// A Float32Array over an ArrayBuffer. Before TypeScript 5.7 that type takes no argument, so this borrows it.
export async function toSamples(recording: Blob, sampleRate: number): Promise<ReturnType<AudioBuffer['getChannelData']>> {
  // An offline context needs no sound output and no click, and decodes at its own rate.
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await context.decodeAudioData(await recording.arrayBuffer());
  // WebKit finds nothing in a recording of a few hundredths of a second, and does not call that a failure.
  if (audio.length === 0) throw new DOMException('The recording holds no sound.', 'EncodingError');
  const samples = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const heard = audio.getChannelData(channel);
    for (let index = 0; index < samples.length; index++) samples[index]! += heard[index]! / audio.numberOfChannels;
  }
  // A decoder can go a little beyond the limits. As 16 bits, such a sample would turn into its opposite. And a file with
  // floating-point samples can hold one that is no number, which is silence here.
  samples.forEach((sample, index) => { samples[index] = Math.max(-1, Math.min(1, sample || 0)); });
  return samples;
}

/**
 * Converts a recording into a WAV file with 16-bit samples at this rate, in one channel. Most speech
 * services that ask for WAV want 16,000 samples a second.
 *
 * Rejects if the browser cannot decode the recording or finds no sound in it, and with a RangeError unless the rate is a whole
 * number. The whole recording is held in memory.
 */
export async function toWav(recording: Blob, sampleRate: number): Promise<File> {
  if (!Number.isInteger(sampleRate)) throw new RangeError('A WAV file needs a whole number of samples a second.');
  const samples = await toSamples(recording, sampleRate);
  const data = samples.length * 2;
  const view = new DataView(new ArrayBuffer(HEADER_BYTES + data));
  const text = (at: number, value: string): void => { for (let index = 0; index < value.length; index++) view.setUint8(at + index, value.charCodeAt(index)); };
  text(0, 'RIFF');
  view.setUint32(4, HEADER_BYTES - 8 + data, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // The size of this section.
  view.setUint16(20, 1, true); // Uncompressed.
  view.setUint16(22, 1, true); // One channel.
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); // Bytes for each sample.
  view.setUint16(34, 16, true); // Bits for each sample.
  text(36, 'data');
  view.setUint32(40, data, true);
  samples.forEach((sample, index) => { view.setInt16(HEADER_BYTES + index * 2, Math.round(sample * 0x7fff), true); });
  const name = 'name' in recording ? String(recording.name).replace(/\.\w+$/, '') : 'recording';
  return toFile([view], 'audio/wav', `${name}.wav`);
}
