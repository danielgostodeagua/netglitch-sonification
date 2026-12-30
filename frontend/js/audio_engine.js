/**
 * Motor de síntese sonora determinística (Web Audio API) + análise FFT.
 * Progressão harmónica lenta com voice-leading suave, oscilação de fita e timbres distintos por regra Mini-IDS.
 */

const CHORD_PROGRESSION = [
  { name: "Am9", notes: [110.0, 130.81, 164.81, 246.94] },     // A2, C3, E3, B3
  { name: "Fmaj9", notes: [87.31, 130.81, 164.81, 196.0] },    // F2, C3, E3, G3
  { name: "Dm9", notes: [73.42, 130.81, 164.81, 220.0] },      // D2, C3, E3, A3
  { name: "Em11", notes: [82.41, 123.47, 164.81, 220.0] },     // E2, B2, E3, A3
];

const CHIME_SCALE_HZ = [220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25];
const CANARY_BELLS_HZ = [523.25, 659.25, 783.99, 987.77];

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

    this.chordIndex = 0;
    this.lastChordSwitch = 0;
    this.lastChimeTime = 0;
  }

  getCurrentChordName() {
    return CHORD_PROGRESSION[this.chordIndex]?.name ?? "Am9";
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
    const entropy = telemetry.port_entropy ?? 0;
    const idsRule = telemetry.ids_rule ?? "NONE";
    const isAnomaly = telemetry.state === "ANOMALY" || telemetry.state === "THROTTLED";

    // Evolução harmónica lenta determinística (troca a cada ~11s em repouso, ~6s em atividade intensa).
    const chordHoldSec = isAnomaly ? 6.0 : 11.0;
    if (now - this.lastChordSwitch >= chordHoldSec) {
      this.lastChordSwitch = now;
      this.chordIndex = (this.chordIndex + 1) % CHORD_PROGRESSION.length;
      const chord = CHORD_PROGRESSION[this.chordIndex];
      chord.notes.forEach((freq, idx) => {
        if (this.padVoices[idx]) {
          this.padVoices[idx].frequency.setTargetAtTime(freq, now, 0.65);
        }
      });
    }

    // Respiração suave do filtro do pad conforme a taxa de tráfego.
    const trafficNorm = Math.min(1, Math.log10(Math.max(10, bps)) / 7);
    const cutoff = isAnomaly ? 440 + severity * 720 : 280 + trafficNorm * 280;
    this.padFilter.frequency.setTargetAtTime(cutoff, now, 0.14);

    // Efeito "tape wobble" estilo Boards of Canada: subtil em normal, mais instável em anomalia/flood.
    const extraFloodWobble = idsRule === "IDS-FLOOD" ? 12 : 0;
    const wobbleCents = isAnomaly ? 9 + severity * 30 + extraFloodWobble : 4.5 + trafficNorm * 5.5;
    this.tapeLfoDepth.gain.setTargetAtTime(wobbleCents, now, 0.12);

    // Textura suave de fita / ar (filtrada abaixo de 1250 Hz).
    const airLevel = isAnomaly ? 0.022 + severity * 0.04 : 0.01 + trafficNorm * 0.016;
    this.airGain.gain.setTargetAtTime(airLevel, now, 0.12);
    this.airFilter.frequency.setTargetAtTime(560 + severity * 640, now, 0.12);

    // Eco estéreo abre suavemente em anomalias.
    const feedback = isAnomaly ? 0.34 + severity * 0.22 : 0.26;
    this.delayFeedback.gain.setTargetAtTime(feedback, now, 0.15);

    if (!isAnomaly) return;

    // Timbres musicais determinísticos diferenciados por assinatura Mini-IDS.
    const minGapSec =
      idsRule === "IDS-ENTROPY" || idsRule === "IDS-SCAN"
        ? Math.max(0.11, 0.34 - Math.min(0.2, entropy * 0.035))
        : Math.max(0.16, 0.44 - severity * 0.24);

    if (now - this.lastChimeTime < minGapSec) return;
    this.lastChimeTime = now;

    const seedIdx = ports + Math.floor(severity * 19) + Math.floor(bps % 11);
    const pan = Math.sin(now * 2.9 + seedIdx) * 0.6;
    const baseGain = 0.038 + severity * 0.068;

    if (idsRule === "IDS-CANARY") {
      // Toque cristalino duplo (alerta claro de porta canário, sem agressividade).
      const bellFreq = CANARY_BELLS_HZ[seedIdx % CANARY_BELLS_HZ.length];
      this._triggerVoice({
        freq: bellFreq,
        endFreq: bellFreq,
        oscType: "triangle",
        fmRatio: 3.0,
        fmIndex: 0.45,
        duration: 0.32,
        peakGain: baseGain * 0.95,
        panValue: -0.45,
        now,
      });
      this._triggerVoice({
        freq: bellFreq * 1.25,
        endFreq: bellFreq * 1.25,
        oscType: "sine",
        fmRatio: 2.0,
        fmIndex: 0.3,
        duration: 0.38,
        peakGain: baseGain * 0.85,
        panValue: 0.45,
        now: now + 0.08,
      });
    } else if (idsRule === "IDS-TX") {
      // Subida melódica suave (fluxo ascendente de saída / upload).
      const freq = CHIME_SCALE_HZ[seedIdx % CHIME_SCALE_HZ.length];
      this._triggerVoice({
        freq,
        endFreq: freq * 1.25,
        oscType: "triangle",
        fmRatio: 2.0,
        fmIndex: 0.32,
        duration: 0.34,
        peakGain: baseGain,
        panValue: pan,
        now,
      });
    } else if (idsRule === "IDS-RX" || idsRule === "IDS-FLOOD") {
      // Gota grave descendente (fluxo de entrada / pressão de rede).
      const freq = CHIME_SCALE_HZ[seedIdx % 5];
      this._triggerVoice({
        freq,
        endFreq: freq * 0.8,
        oscType: "sine",
        fmRatio: 1.5,
        fmIndex: 0.28,
        duration: 0.42,
        peakGain: baseGain * 1.05,
        panValue: pan * 0.5,
        now,
      });
    } else {
      // IDS-SCAN / IDS-ENTROPY / IDS-SPIKE: micro-pulsos IDM curtos estilo Warp/Aphex.
      const freq = CHIME_SCALE_HZ[seedIdx % CHIME_SCALE_HZ.length];
      this._triggerVoice({
        freq,
        endFreq: freq,
        oscType: "sine",
        fmRatio: 2.5,
        fmIndex: 0.38,
        duration: 0.22,
        peakGain: baseGain * 0.9,
        panValue: pan,
        now,
      });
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

  _triggerVoice({ freq, endFreq, oscType, fmRatio, fmIndex, duration, peakGain, panValue, now }) {
    const osc = this.ctx.createOscillator();
    const subMod = this.ctx.createOscillator();
    const modGain = this.ctx.createGain();
    const env = this.ctx.createGain();
    const pan = this.ctx.createStereoPanner();

    osc.type = oscType;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration * 0.85);
    }

    subMod.type = "sine";
    subMod.frequency.setValueAtTime(freq * fmRatio, now);
    modGain.gain.setValueAtTime(freq * fmIndex, now);
    modGain.gain.exponentialRampToValueAtTime(1.0, now + duration * 0.6);

    subMod.connect(modGain);
    modGain.connect(osc.frequency);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    pan.pan.setValueAtTime(Math.max(-1, Math.min(1, panValue)), now);

    osc.connect(env);
    env.connect(pan);
    pan.connect(this.padFilter);
    pan.connect(this.delayNode);

    osc.start(now);
    subMod.start(now);
    osc.stop(now + duration + 0.04);
    subMod.stop(now + duration + 0.04);
  }

  _setupGraph() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();
    this.lastChordSwitch = this.ctx.currentTime;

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
    delayTone.frequency.value = 820;

    this.delayFeedback = this.ctx.createGain();
    this.delayFeedback.gain.value = 0.26;

    const delayWet = this.ctx.createGain();
    delayWet.gain.value = 0.34;

    this.padFilter.connect(this.padGain);
    this.padGain.connect(this.masterGain);

    this.padFilter.connect(this.delayNode);
    this.delayNode.connect(delayTone);
    delayTone.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    delayTone.connect(delayWet);
    delayWet.connect(this.masterGain);

    // LFO lento para simular oscilação de fita magnética.
    const tapeLfo = this.ctx.createOscillator();
    tapeLfo.type = "sine";
    tapeLfo.frequency.value = 0.26;

    this.tapeLfoDepth = this.ctx.createGain();
    this.tapeLfoDepth.gain.value = 5.5;
    tapeLfo.connect(this.tapeLfoDepth);

    CHORD_PROGRESSION[0].notes.forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx % 2 === 0 ? "sine" : "triangle";
      osc.frequency.value = freq;

      const voiceGain = this.ctx.createGain();
      voiceGain.gain.value = idx === 0 ? 0.33 : 0.16;

      this.tapeLfoDepth.connect(osc.detune);
      osc.connect(voiceGain);
      voiceGain.connect(this.padFilter);
      osc.start();
      this.padVoices.push(osc);
    });
    tapeLfo.start();

    // Camada de textura suave tipo vinil/fita.
    const airBuffer = this._createSoftPinkNoiseBuffer(3);
    const airSource = this.ctx.createBufferSource();
    airSource.buffer = airBuffer;
    airSource.loop = true;

    this.airFilter = this.ctx.createBiquadFilter();
    this.airFilter.type = "lowpass";
    this.airFilter.frequency.value = 600;
    this.airFilter.Q.value = 0.7;

    this.airGain = this.ctx.createGain();
    this.airGain.gain.value = 0.012;

    airSource.connect(this.airFilter);
    this.airFilter.connect(this.airGain);
    this.airGain.connect(this.masterGain);
    airSource.start();
  }

  _createSoftPinkNoiseBuffer(seconds) {
    const length = Math.floor(this.ctx.sampleRate * seconds);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const channel = buffer.getChannelData(0);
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
