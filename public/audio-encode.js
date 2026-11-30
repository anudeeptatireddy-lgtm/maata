// public/audio-encode.js
//
// MediaRecorder on Android Chrome records webm/opus by default; Gemini's
// inline audio input is documented as reliable with wav/mp3. Rather than gamble on
// requesting a wav-compatible mimeType at record time (spotty browser
// support), we always transcode in the browser: decode whatever the
// recorder gave us with the Web Audio API, downmix to mono, and hand-encode
// a 16-bit PCM WAV — exactly the fallback path the PRD calls out
// ("transcode in the browser before encoding to base64").

/**
 * @param {Blob} blob - raw recording from MediaRecorder, any container the
 *   browser's decodeAudioData supports.
 * @returns {Promise<{blob: Blob, base64: string, sampleRate: number, durationSec: number}>}
 */
export async function recordingToWav(blob) {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  let audioBuffer;
  try {
    audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    ctx.close();
  }

  const mono = downmixToMono(audioBuffer);
  const wavBlob = encodeWav(mono, audioBuffer.sampleRate);
  const base64 = await blobToBase64(wavBlob);

  return { blob: wavBlob, base64, sampleRate: audioBuffer.sampleRate, durationSec: audioBuffer.duration };
}

function downmixToMono(audioBuffer) {
  const { numberOfChannels, length } = audioBuffer;
  if (numberOfChannels === 1) return audioBuffer.getChannelData(0);
  const out = new Float32Array(length);
  for (let ch = 0; ch < numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) out[i] += data[i] / numberOfChannels;
  }
  return out;
}

/** @param {Float32Array} samples @param {number} sampleRate */
function encodeWav(samples, sampleRate) {
  const bytesPerSample = 2; // 16-bit PCM
  const blockAlign = bytesPerSample; // mono
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // audio format = PCM
  view.setUint16(22, 1, true); // channels = mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
