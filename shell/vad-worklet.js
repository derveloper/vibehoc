class VoiceActivityProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.windowSize = 320;
    this.preRoll = new Float32Array(3200);
    this.preWrite = 0;
    this.preCount = 0;
    this.window = [];
    this.utterance = [];
    this.floorValues = [];
    this.floor = 0.002;
    this.above = 0;
    this.silence = 0;
    this.voicedSamples = 0;
    this.speaking = false;
    this.muted = false;
    this.suppressed = false;
    this.resampleCount = 0;
    this.resampleSum = 0;
    this.resamplePhase = 0;
    this.levelWindows = 0;
    this.port.onmessage = ({ data }) => {
      if (data?.type === "mute") this.muted = Boolean(data.value);
      if (data?.type === "suppress") this.suppressed = Boolean(data.value);
      if (this.muted || this.suppressed) this.reset(true);
    };
  }

  reset(dropPreRoll = false) {
    this.window = [];
    this.utterance = [];
    this.above = 0;
    this.silence = 0;
    this.voicedSamples = 0;
    this.speaking = false;
    if (dropPreRoll) {
      this.preWrite = 0;
      this.preCount = 0;
      this.resampleCount = 0;
      this.resampleSum = 0;
      this.resamplePhase = 0;
    }
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    if (this.muted || this.suppressed) return true;
    for (const sample of input) this.downsample(sample);
    return true;
  }

  downsample(sample) {
    this.resampleSum += sample;
    this.resampleCount++;
    this.resamplePhase += this.targetRate;
    if (this.resamplePhase < sampleRate) return;
    this.resamplePhase -= sampleRate;
    const averaged = this.resampleSum / this.resampleCount;
    this.resampleSum = 0;
    this.resampleCount = 0;
    this.pushSample(averaged);
  }

  pushSample(sample) {
    this.preRoll[this.preWrite] = sample;
    this.preWrite = (this.preWrite + 1) % this.preRoll.length;
    this.preCount = Math.min(this.preCount + 1, this.preRoll.length);
    if (this.speaking) {
      this.utterance.push(sample);
      if (this.utterance.length >= 240000) this.finish();
    }
    this.window.push(sample);
    if (this.window.length === this.windowSize) this.analyseWindow();
  }

  analyseWindow() {
    let energy = 0;
    for (const sample of this.window) energy += sample * sample;
    const rms = Math.sqrt(energy / this.window.length);
    this.window.length = 0;
    this.floorValues.push(rms);
    if (this.floorValues.length > 100) this.floorValues.shift();
    const trailingMinimum = Math.min(...this.floorValues);
    this.floor = Math.min(this.floor * 1.02, trailingMinimum);
    const voiced = rms > Math.max(this.floor * 3, 0.006);
    this.levelWindows++;
    if (this.levelWindows === 5) {
      this.levelWindows = 0;
      this.port.postMessage({ type: "level", rms });
    }

    if (!this.speaking) {
      this.above = voiced ? this.above + 1 : 0;
      if (this.above >= 2) {
        this.speaking = true;
        this.utterance = this.readPreRoll();
        this.voicedSamples = this.above * this.windowSize;
        this.silence = 0;
      }
      return;
    }

    if (voiced) {
      this.voicedSamples += this.windowSize;
      this.silence = 0;
    } else {
      this.silence++;
      if (this.silence >= 25) this.finish();
    }
  }

  readPreRoll() {
    const result = new Array(this.preCount);
    const start = (this.preWrite - this.preCount + this.preRoll.length) % this.preRoll.length;
    for (let index = 0; index < this.preCount; index++) {
      result[index] = this.preRoll[(start + index) % this.preRoll.length];
    }
    return result;
  }

  finish() {
    const utterance = this.utterance;
    const voicedSamples = this.voicedSamples;
    this.reset();
    if (voicedSamples < 2880 || !utterance.length) return; // min 180ms voiced (Einwortbefehle wie "Stopp"; filtert 120ms-Beeps)
    const pcm = new Int16Array(utterance.length);
    for (let index = 0; index < utterance.length; index++) {
      pcm[index] = Math.max(-1, Math.min(1, utterance[index])) * 32767;
    }
    this.port.postMessage({ type: "utterance", pcm }, [pcm.buffer]);
  }
}

registerProcessor("vad", VoiceActivityProcessor);
