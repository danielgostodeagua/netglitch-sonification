/**
 * Motor de síntese sonora determinística (Web Audio API) + análise FFT.
 * Estética ambiente analógica/IDM (inspiração Aphex Twin SAW / Boards of Canada):
 * pads quentes com ligeiro warp de fita e micro-pulsações musicais suaves em anomalias.
 */

const AMBIENT_CHORD_HZ = [110.0, 130.81, 164.81, 246.94]; // Am9 (A2, C3, E3, B3)
const CHIME_SCALE_HZ = [220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 659.25];

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.standby = false;
    this.volume = 0.45;

    this.masterGain = null;
    this.analyser = null;
    this.freqData = null;

    this.padVoices = [];
    this.tapeLfoDepth = null;
    this.padFilter = null;
    this.padGain = null;
    this.delayNode = null;
    this.delayFeedback = null;

    this.airFilter = null;
    this.airGain = null;

    this.lastChimeTime = 0;
  }

  async toggle() {
    if (!this.ctx) {
      this._setupGraph();
    }
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.enabled = !this.enabled;
    this._syncMaster();
    return this.enabled;
  }

  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, value));
    this._syncMaster();
  }

  setStandby(isStandby) {
    this.standby = isStandby;
    this._syncMaster();
  }

  _syncMaster() {
    if (!this.ctx || !this.masterGain) return;
    const target = this.enabled && !this.standby ? this.volume * 0.75 : 0.0;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.09);
  }

  update(telemetry) {
    if (!this.ctx || !this.enabled || this.standby) return;
    const now = this.ctx.currentTime;

    const severity = Math.max(0, Math.min(1, telemetry.severity ?? 0));
    const bps = telemetry.bytes_per_sec ?? 0;
    const ports = telemetry.unique_local_ports ?? 0;
    const isAnomaly = telemetry.state === "ANOMALY" || telemetry.state === "THROTTLED";

    // Respiração suave do filtro do pad conforme a taxa de tráfego.
    const trafficNorm = Math.min(1, Math.log10(Math.max(10, bps)) / 7);
    const cutoff = isAnomaly ? 420 + severity * 680 : 260 + trafficNorm * 280;
    this.padFilter.frequency.setTargetAtTime(cutoff, now, 0.14);

    // Efeito "tape wobble" estilo Boards of Canada: subtil em normal, mais instável em anomalia.
    const wobbleCents = isAnomaly ? 8 + severity * 34 : 5 + trafficNorm * 6;
    this.tapeLfoDepth.gain.setTargetAtTime(wobbleCents, now, 0.12);

    // Textura suave de fita / ar (sempre macia, filtrada abaixo de 1200 Hz).
    const airLevel = isAnomaly ? 0.025 + severity * 0.045 : 0.012 + trafficNorm * 0.018;
    this.airGain.gain.setTargetAtTime(airLevel, now, 0.12);
    this.airFilter.frequency.setTargetAtTime(550 + severity * 650, now, 0.12);

    // Eco de fita abre ligeiramente em anomalias.
    const feedback = isAnomaly ? 0.34 + severity * 0.22 : 0.25;
    this.delayFeedback.gain.setTargetAtTime(feedback, now, 0.15);

    // Micro-notas percussivas determinísticas (estilo IDM/Aphex) apenas durante anomalia, com volume controlado.
    if (isAnomaly) {
      const minGapSec = Math.max(0.14, 0.42 - severity * 0.26);
      if (now - this.lastChimeTime >= minGapSec) {
        this.lastChimeTime = now;
        const noteIdx = (ports + Math.floor(severity * 17) + Math.floor(bps % 7)) % CHIME_SCALE_HZ.length;
        const freq = CHIME_SCALE_HZ[noteIdx];
        const pan = Math.sin(now * 2.7 + noteIdx) * 0.55;
        this._triggerSoftPluck(freq, 0.04 + severity * 0.075, pan, now);
      }
    }
  }

  getBands() {
    if (!this.analyser || !this.enabled || this.standby) {
      return { bass: 0, mid: 0, treble: 0 };
    }
    this.analyser.getByteFrequencyData(this.freqData);
    const len = this.freqData.length;
    const avgRange = (start, end) => {
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let i = start; i < end; i++) sum += this.freqData[i];
      return sum / (count * 255);
    };
    return {
      bass: avgRange(0, Math.floor(len * 0.14)),
      mid: avgRange(Math.floor(len * 0.14), Math.floor(len * 0.48)),
      treble: avgRange(Math.floor(len * 0.48), len),
    };
  }

  _triggerSoftPluck(freq, peakGain, panValue, now) {
    const osc = this.ctx.createOscillator();
    const subMod = this.ctx.createOscillator();
    const modGain = this.ctx.createGain();
    const env = this.ctx.createGain();
    const pan = this.ctx.createStereoPanner();

    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);

    // Modulação FM muito suave (rácio 2:1, estilo sino analógico/Rhodes).
    subMod.type = "sine";
    subMod.frequency.setValueAtTime(freq * 2, now);
    modGain.gain.setValueAtTime(freq * 0.35, now);
    modGain.gain.exponentialRampToValueAtTime(1.0, now + 0.18);

    subMod.connect(modGain);
    modGain.connect(osc.frequency);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);

    pan.pan.setValueAtTime(panValue, now);

    osc.connect(env);
    env.connect(pan);
    pan.connect(this.padFilter);
    pan.connect(this.delayNode);

    osc.start(now);
    subMod.start(now);
    osc.stop(now + 0.4);
    subMod.stop(now + 0.4);
  }

  _setupGraph() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.0;

    // Limiter suave de segurança para nunca saturar nem agredir o ouvido.
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -16;
    limiter.knee.value = 18;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.18;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.82;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

    this.masterGain.connect(limiter);
    limiter.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    // Filtro quente do pad + eco de fita filtrado.
    this.padFilter = this.ctx.createBiquadFilter();
    this.padFilter.type = "lowpass";
    this.padFilter.frequency.value = 320;
    this.padFilter.Q.value = 0.9;

    this.padGain = this.ctx.createGain();
    this.padGain.gain.value = 0.42;

    this.delayNode = this.ctx.createDelay(1.0);
    this.delayNode.delayTime.value = 0.38;

    const delayTone = this.ctx.createBiquadFilter();
    delayTone.type = "lowpass";
    delayTone.frequency.value = 780;

    this.delayFeedback = this.ctx.createGain();
    this.delayFeedback.gain.value = 0.25;

    const delayWet = this.ctx.createGain();
    delayWet.gain.value = 0.32;

    this.padFilter.connect(this.padGain);
    this.padGain.connect(this.masterGain);

    this.padFilter.connect(this.delayNode);
    this.delayNode.connect(delayTone);
    delayTone.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    delayTone.connect(delayWet);
    delayWet.connect(this.masterGain);

    // LFO lento para simular oscilação de fita magnética (BoC feel).
    const tapeLfo = this.ctx.createOscillator();
    tapeLfo.type = "sine";
    tapeLfo.frequency.value = 0.28;

    this.tapeLfoDepth = this.ctx.createGain();
    this.tapeLfoDepth.gain.value = 6.0;
    tapeLfo.connect(this.tapeLfoDepth);

    AMBIENT_CHORD_HZ.forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx % 2 === 0 ? "sine" : "triangle";
      osc.frequency.value = freq;

      const voiceGain = this.ctx.createGain();
      voiceGain.gain.value = idx === 0 ? 0.34 : 0.16;

      this.tapeLfoDepth.connect(osc.detune);
      osc.connect(voiceGain);
      voiceGain.connect(this.padFilter);
      osc.start();
      this.padVoices.push(osc);
    });
    tapeLfo.start();

    // Camada de textura suave tipo vinil/fita (baixa amplitude e passa-baixo).
    const airBuffer = this._createSoftPinkNoiseBuffer(3);
    const airSource = this.ctx.createBufferSource();
    airSource.buffer = airBuffer;
    airSource.loop = true;

    this.airFilter = this.ctx.createBiquadFilter();
    this.airFilter.type = "lowpass";
    this.airFilter.frequency.value = 600;
    this.airFilter.Q.value = 0.7;

    this.airGain = this.ctx.createGain();
    this.airGain.gain.value = 0.015;

    airSource.connect(this.airFilter);
    this.airFilter.connect(this.airGain);
    this.airGain.connect(this.masterGain);
    airSource.start();
  }

  _createSoftPinkNoiseBuffer(seconds) {
    const length = Math.floor(this.ctx.sampleRate * seconds);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    // Ruído rosa suave determinístico (filtro simples de 1 polo sobre PRNG determinístico).
    let seed = 0x1337beef;
    let last = 0;
    for (let i = 0; i < length; i++) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      last = last * 0.96 + white * 0.04;
      channel[i] = last * 1.4;
    }
    return buffer;
  }
}
