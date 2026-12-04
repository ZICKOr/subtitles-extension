// AudioWorkletProcessor: downsamples captured tab audio to 16 kHz mono Float32 PCM
// and emits 100 ms frames (1600 samples) with RMS energy for voice activity detection.

class LiveSubAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.frameSize = 1600; // 100ms at 16kHz
    this.outBuffer = new Float32Array(this.frameSize);
    this.outIndex = 0;
    this.resampleOffset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 ? input[1] : null;
    const len = ch0.length;

    // Downsample from AudioContext `sampleRate` to 16kHz mono via linear interpolation
    const ratio = sampleRate / this.targetRate;
    let pos = this.resampleOffset;

    while (pos < len) {
      const idx0 = Math.floor(pos);
      const idx1 = Math.min(idx0 + 1, len - 1);
      const frac = pos - idx0;

      const s0 = ch1 ? 0.5 * (ch0[idx0] + ch1[idx0]) : ch0[idx0];
      const s1 = ch1 ? 0.5 * (ch0[idx1] + ch1[idx1]) : ch0[idx1];
      const sample = s0 + (s1 - s0) * frac;

      this.outBuffer[this.outIndex++] = sample;

      if (this.outIndex >= this.frameSize) {
        let sumSq = 0;
        for (let i = 0; i < this.frameSize; i++) {
          const v = this.outBuffer[i];
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / this.frameSize);
        const frame = this.outBuffer;
        this.port.postMessage({ pcm: frame, rms }, [frame.buffer]);
        this.outBuffer = new Float32Array(this.frameSize);
        this.outIndex = 0;
      }

      pos += ratio;
    }

    this.resampleOffset = pos - len;
    return true;
  }
}

registerProcessor('livesub-audio-processor', LiveSubAudioProcessor);
