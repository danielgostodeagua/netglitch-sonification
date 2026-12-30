/**
 * Motor visual WebGL2 com pipeline Ping-Pong FBO para efeito real de Datamosh,
 * deslocamento por macroblocos e 4 composições geométricas monocromáticas de base.
 */

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Passo 1 (Feedback FBO): combina imagem atual com o frame anterior deslocado (Datamosh).
const MOSH_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_texA;
uniform sampler2D u_texB;
uniform sampler2D u_prevFrame;
uniform vec2 u_texASize;
uniform vec2 u_texBSize;
uniform vec2 u_resolution;
uniform float u_mix;
uniform float u_time;
uniform float u_severity;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;
uniform float u_hasPrev;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 coverUv(vec2 uv, vec2 screenSize, vec2 texSize) {
  float screenAspect = screenSize.x / max(screenSize.y, 1.0);
  float texAspect = texSize.x / max(texSize.y, 1.0);
  vec2 scale = vec2(1.0);
  if (screenAspect > texAspect) {
    scale.y = texAspect / screenAspect;
  } else {
    scale.x = screenAspect / texAspect;
  }
  return (uv - 0.5) * scale + 0.5;
}

vec3 sampleBlended(vec2 uv, vec2 shift) {
  vec2 uvA = coverUv(uv + shift, u_resolution, u_texASize);
  vec2 uvB = coverUv(uv + shift, u_resolution, u_texBSize);
  uvA.y = 1.0 - uvA.y;
  uvB.y = 1.0 - uvB.y;
  vec3 colA = texture(u_texA, clamp(uvA, 0.0, 1.0)).rgb;
  vec3 colB = texture(u_texB, clamp(uvB, 0.0, 1.0)).rgb;
  return mix(colA, colB, u_mix);
}

void main() {
  vec2 uv = v_uv;
  float glitch = clamp(u_severity, 0.0, 1.0);

  // Impulso seco com os graves do áudio.
  float pulse = 1.0 - u_bass * (0.014 + glitch * 0.035);
  vec2 freshUv = (uv - 0.5) * pulse + 0.5;

  // Cortes horizontais secos em anomalias.
  float timeStep = floor(u_time * (9.0 + glitch * 22.0));
  float bandId = floor(freshUv.y * (20.0 + glitch * 56.0));
  float bandNoise = hash11(bandId * 17.3 + timeStep * 31.7);
  float activeBand = step(1.0 - glitch * 0.56, bandNoise);
  float dispX = (hash11(bandId + timeStep) - 0.5) * (0.016 + glitch * 0.20 + u_mid * 0.05) * activeBand;

  // Desvio cromático contido (evita aspeto néon exagerado em repouso).
  float chroma = 0.0004 + glitch * 0.018 + u_treble * 0.007;
  vec2 baseShift = vec2(dispX, 0.0);
  float r = sampleBlended(freshUv, baseShift + vec2(chroma, 0.0)).r;
  float g = sampleBlended(freshUv, baseShift).g;
  float b = sampleBlended(freshUv, baseShift - vec2(chroma, 0.0)).b;
  vec3 freshCol = vec3(r, g, b);

  // Vetor de movimento por macroblocos (Datamosh sobre o frame anterior).
  vec2 blockGrid = vec2(30.0, 18.0);
  vec2 blockId = floor(uv * blockGrid);
  float moshTick = floor(u_time * (4.0 + glitch * 11.0));
  float blockRandA = hash21(blockId + moshTick * 0.37);
  float blockRandB = hash21(blockId * 1.7 + moshTick * 0.91);

  vec2 blockVel = vec2(blockRandA - 0.5, (blockRandB - 0.54) * 0.72) * (0.003 + glitch * 0.038 + u_mid * 0.014);
  vec3 prevCol = texture(u_prevFrame, clamp(uv + blockVel, 0.0, 1.0)).rgb;

  float quantGate = step(0.55, glitch) * step(0.74, blockRandA);
  prevCol = mix(prevCol, floor(prevCol * 5.0) / 5.0, quantGate * 0.45);

  float blockMask = step(1.0 - (0.12 + glitch * 0.80), blockRandB);
  float keepPrev = mix(0.04, 0.86 + glitch * 0.10, smoothstep(0.18, 0.75, glitch) * blockMask);
  keepPrev *= u_hasPrev;

  vec3 mixed = mix(freshCol, prevCol, clamp(keepPrev, 0.0, 0.95));
  outColor = vec4(mixed, 1.0);
}
`;

// Passo 2 (Ecrã): contraste cru, grão subtil e perda de sincronismo horizontal em picos severos.
const DISPLAY_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_frame;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_severity;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 col = texture(u_frame, v_uv).rgb;
  float glitch = clamp(u_severity, 0.0, 1.0);

  // Corte seco de luminância (estilo perda de sync de sinal) em picos extremos.
  float timeStep = floor(u_time * 20.0);
  float bandId = floor(v_uv.y * 36.0);
  float hardSlice = step(0.80, glitch) * step(0.92, hash11(timeStep * 13.1 + bandId));
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(step(0.45, 1.0 - luma)), hardSlice * 0.65);

  // Grão fino determinístico de película / osciloscópio (sem vinheta pesada).
  float grain = (hash21(v_uv * u_resolution + fract(u_time) * 100.0) - 0.5) * 0.035;
  col = clamp(col + grain, 0.0, 1.0);

  outColor = vec4(col, 1.0);
}
`;

export class VisualEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", { antialias: false });
    if (!this.gl) {
      throw new Error("WebGL2 não suportado neste browser.");
    }

    this.textures = [];
    this.userTextures = [];
    this.currentIdx = 0;
    this.nextIdx = 0;
    this.mixProgress = 0;
    this.lastSwitchMs = performance.now();

    this.fbos = [null, null];
    this.readIdx = 0;
    this.hasPrevFrame = false;
    this.glitchIntensity = 1.0;

    this._initPipelines();
    this._createFallbackTextures();
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height || !this.fbos[0]) {
      this.canvas.width = width;
      this.canvas.height = height;
      this._allocatePingPongFbos(width, height);
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  async loadImageFiles(fileList) {
    const MAX_IMAGES = 32;
    const imageFiles = Array.from(fileList)
      .filter((file) =>
        file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_IMAGES);
    if (imageFiles.length === 0) return 0;

    const loaded = [];
    for (const file of imageFiles) {
      try {
        const bitmap = await createImageBitmap(file);
        const tex = this._uploadTexture(bitmap);
        loaded.push({ tex, width: bitmap.width, height: bitmap.height });
        bitmap.close();
      } catch {
        // Ignora ficheiros corrompidos ou formatos não descodificáveis.
      }
    }

    if (loaded.length === 0) return 0;

    for (const item of this.userTextures) {
      this.gl.deleteTexture(item.tex);
    }
    this.userTextures = loaded;
    this.textures = loaded;
    this.currentIdx = 0;
    this.nextIdx = loaded.length > 1 ? 1 : 0;
    this.mixProgress = 0;
    this.lastSwitchMs = performance.now();
    this.hasPrevFrame = false;
    return loaded.length;
  }

  setGlitchIntensity(multiplier) {
    this.glitchIntensity = Math.max(0, Math.min(1.5, Number(multiplier) || 0));
  }

  nextImage() {
    if (this.textures.length <= 1) return;
    this.currentIdx = this.nextIdx;
    this.nextIdx = (this.nextIdx + 1) % this.textures.length;
    this.mixProgress = 0;
    this.lastSwitchMs = performance.now();
  }

  render(nowMs, telemetry, bands) {
    const gl = this.gl;
    if (this.textures.length === 0 || !this.fbos[0]) return;

    const isThrottled = telemetry.state === "THROTTLED";
    const baseSeverity = isThrottled ? Math.min(0.85, telemetry.severity ?? 0.85) : (telemetry.severity ?? 0);
    const severity = Math.min(1.0, baseSeverity * this.glitchIntensity);

    const holdMs = Math.max(450, 5200 - severity * 4300);
    if (this.textures.length > 1) {
      const elapsed = nowMs - this.lastSwitchMs;
      this.mixProgress = Math.min(1, elapsed / holdMs);
      if (elapsed >= holdMs) {
        this.currentIdx = this.nextIdx;
        this.nextIdx = (this.nextIdx + 1) % this.textures.length;
        this.mixProgress = 0;
        this.lastSwitchMs = nowMs;
      }
    } else {
      this.mixProgress = 0;
    }

    const itemA = this.textures[this.currentIdx];
    const itemB = this.textures[this.nextIdx];
    const writeIdx = 1 - this.readIdx;
    const readFbo = this.fbos[this.readIdx];
    const writeFbo = this.fbos[writeIdx];

    gl.bindVertexArray(this.vao);

    // --- Passe 1: renderiza o Datamosh para o FBO de destino ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, writeFbo.fbo);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.moshProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, itemA.tex);
    gl.uniform1i(this.moshLocs.texA, 0);
    gl.uniform2f(this.moshLocs.texASize, itemA.width, itemA.height);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, itemB.tex);
    gl.uniform1i(this.moshLocs.texB, 1);
    gl.uniform2f(this.moshLocs.texBSize, itemB.width, itemB.height);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, readFbo.tex);
    gl.uniform1i(this.moshLocs.prevFrame, 2);

    gl.uniform2f(this.moshLocs.resolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.moshLocs.mix, this.mixProgress);
    gl.uniform1f(this.moshLocs.time, nowMs * 0.001);
    gl.uniform1f(this.moshLocs.severity, severity);
    gl.uniform1f(this.moshLocs.bass, bands.bass);
    gl.uniform1f(this.moshLocs.mid, bands.mid);
    gl.uniform1f(this.moshLocs.treble, bands.treble);
    gl.uniform1f(this.moshLocs.hasPrev, this.hasPrevFrame ? 1.0 : 0.0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // --- Passe 2: apresenta o resultado final no ecrã ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.displayProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, writeFbo.tex);
    gl.uniform1i(this.displayLocs.frame, 0);
    gl.uniform2f(this.displayLocs.resolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.displayLocs.time, nowMs * 0.001);
    gl.uniform1f(this.displayLocs.severity, severity);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    this.readIdx = writeIdx;
    this.hasPrevFrame = true;
  }

  _initPipelines() {
    const gl = this.gl;
    const vs = _compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const moshFs = _compileShader(gl, gl.FRAGMENT_SHADER, MOSH_FRAGMENT_SHADER);
    const dispFs = _compileShader(gl, gl.FRAGMENT_SHADER, DISPLAY_FRAGMENT_SHADER);

    this.moshProgram = _linkProgram(gl, vs, moshFs);
    this.displayProgram = _linkProgram(gl, vs, dispFs);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const posLoc = 0;
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;

    this.moshLocs = {
      texA: gl.getUniformLocation(this.moshProgram, "u_texA"),
      texB: gl.getUniformLocation(this.moshProgram, "u_texB"),
      prevFrame: gl.getUniformLocation(this.moshProgram, "u_prevFrame"),
      texASize: gl.getUniformLocation(this.moshProgram, "u_texASize"),
      texBSize: gl.getUniformLocation(this.moshProgram, "u_texBSize"),
      resolution: gl.getUniformLocation(this.moshProgram, "u_resolution"),
      mix: gl.getUniformLocation(this.moshProgram, "u_mix"),
      time: gl.getUniformLocation(this.moshProgram, "u_time"),
      severity: gl.getUniformLocation(this.moshProgram, "u_severity"),
      bass: gl.getUniformLocation(this.moshProgram, "u_bass"),
      mid: gl.getUniformLocation(this.moshProgram, "u_mid"),
      treble: gl.getUniformLocation(this.moshProgram, "u_treble"),
      hasPrev: gl.getUniformLocation(this.moshProgram, "u_hasPrev"),
    };

    this.displayLocs = {
      frame: gl.getUniformLocation(this.displayProgram, "u_frame"),
      resolution: gl.getUniformLocation(this.displayProgram, "u_resolution"),
      time: gl.getUniformLocation(this.displayProgram, "u_time"),
      severity: gl.getUniformLocation(this.displayProgram, "u_severity"),
    };
  }

  _allocatePingPongFbos(width, height) {
    const gl = this.gl;
    for (const old of this.fbos) {
      if (old) {
        gl.deleteFramebuffer(old.fbo);
        gl.deleteTexture(old.tex);
      }
    }

    this.fbos = [0, 1].map(() => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.clearColor(0.02, 0.02, 0.02, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { fbo, tex };
    });

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.readIdx = 0;
    this.hasPrevFrame = false;
  }

  _uploadTexture(source) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }

  _createFallbackTextures() {
    this.textures = [0, 1, 2, 3].map((variant) => {
      const c = document.createElement("canvas");
      c.width = 1280;
      c.height = 720;
      const ctx = c.getContext("2d");
      _renderDefaultPlate(ctx, c.width, c.height, variant);
      return { tex: this._uploadTexture(c), width: c.width, height: c.height };
    });
    this.currentIdx = 0;
    this.nextIdx = 1;
  }
}

function _renderDefaultPlate(ctx, w, h, variant) {
  ctx.fillStyle = "#060606";
  ctx.fillRect(0, 0, w, h);

  if (variant === 0) {
    // Estratos de impulsos verticais monocromáticos (estilo matriz de sinal puro, sem texto).
    const bands = [
      { y: 54, bh: 112, step: 6, duty: 0.55, seed: 11, col: "#e4e4e4" },
      { y: 192, bh: 68, step: 3, duty: 0.35, seed: 37, col: "#8a8a8a" },
      { y: 288, bh: 164, step: 12, duty: 0.62, seed: 73, col: "#ebebeb" },
      { y: 480, bh: 86, step: 4, duty: 0.42, seed: 109, col: "#b0b0b0" },
      { y: 590, bh: 76, step: 8, duty: 0.5, seed: 151, col: "#dcdcdc" },
    ];
    let s = 0x51f3a9;
    for (const b of bands) {
      ctx.strokeStyle = "#1f1f1f";
      ctx.strokeRect(360, b.y, w - 410, b.bh);
      for (let x = 364; x < w - 54; x += b.step) {
        s = (1664525 * (s + b.seed) + 1013904223) >>> 0;
        const r = s / 0xffffffff;
        if (r < b.duty) {
          ctx.fillStyle = r < 0.08 ? "#ff2a1f" : b.col;
          const bw = Math.max(1, Math.floor(b.step * (0.35 + (r % 0.5))));
          ctx.fillRect(x, b.y + 4, bw, b.bh - 8);
        }
      }
    }
  } else if (variant === 1) {
    // Planos geométricos de alto contraste.
    ctx.fillStyle = "#121212";
    ctx.fillRect(340, 0, w - 340, h);

    const slabs = [
      ["#080808", 380, 40, 390, 640],
      ["#e2e2e2", 520, 96, 18, 528],
      ["#1d1d1d", 566, 96, 280, 528],
      ["#d8d8d8", 870, 40, 120, 310],
      ["#2a2a2a", 870, 372, 290, 308],
      ["#ededed", 1184, 40, 36, 640],
    ];
    for (const [col, x, y, sw, sh] of slabs) {
      ctx.fillStyle = col;
      ctx.fillRect(x, y, sw, sh);
    }

    // Feixe diagonal cortante em contraste seco.
    ctx.fillStyle = "rgba(238, 238, 238, 0.86)";
    ctx.beginPath();
    ctx.moveTo(430, 680);
    ctx.lineTo(650, 40);
    ctx.lineTo(664, 40);
    ctx.lineTo(444, 680);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#333333";
    ctx.lineWidth = 1;
    for (let y = 40; y <= 680; y += 80) {
      ctx.beginPath();
      ctx.moveTo(340, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  } else if (variant === 2) {
    // Interferência topográfica recortada por máscaras retangulares rígidas.
    ctx.save();
    ctx.beginPath();
    ctx.rect(368, 56, 856, 608);
    ctx.clip();

    ctx.strokeStyle = "#dcdcdc";
    ctx.lineWidth = 1.6;
    for (let i = -14; i < 36; i++) {
      ctx.beginPath();
      const baseY = i * 24;
      for (let x = 360; x <= w - 40; x += 8) {
        const dx = (x - 790) * 0.008;
        const dy = (baseY - 360) * 0.008;
        const ridge = Math.sin(dx * dx + dy * dy * 1.4) * 34 + Math.cos(x * 0.022) * 8;
        const py = baseY + ridge;
        if (x === 360) ctx.moveTo(x, py);
        else ctx.lineTo(x, py);
      }
      ctx.stroke();
    }

    // Recortes retangulares que interrompem o campo de linhas.
    ctx.fillStyle = "#060606";
    ctx.fillRect(490, 150, 210, 420);
    ctx.fillRect(830, 240, 260, 180);

    ctx.strokeStyle = "#e6e6e6";
    ctx.lineWidth = 2;
    ctx.strokeRect(490, 150, 210, 420);
    ctx.strokeStyle = "#ff2a1f";
    ctx.strokeRect(830, 240, 260, 180);
    ctx.restore();
  } else {
    // Grelha estrutural modular com meio-tom determinístico (halftone quadrado) e tensão ortogonal.
    const cols = 16;
    const rows = 10;
    const ox = 368;
    const oy = 56;
    const cw = 53;
    const ch = 60;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = ox + c * cw;
        const y = oy + r * ch;
        ctx.strokeStyle = "#1d1d1d";
        ctx.strokeRect(x, y, cw, ch);

        const wave = Math.abs(Math.sin(c * 0.48 - r * 0.62));
        if (wave > 0.32) {
          const sq = Math.floor((wave - 0.25) * 34);
          ctx.fillStyle = wave > 0.93 ? "#e5e5e5" : "#9a9a9a";
          ctx.fillRect(x + (cw - sq) / 2, y + (ch - sq) / 2, sq, sq);
        }
      }
    }

    // Traves ortogonais sólidas de alto contraste.
    ctx.fillStyle = "#ebebeb";
    ctx.fillRect(ox, oy + ch * 4, cw * cols, 6);
    ctx.fillRect(ox + cw * 9, oy, 6, ch * rows);
  }
}

function _compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error("Erro no shader GLSL: " + gl.getShaderInfoLog(shader));
  }
  return shader;
}

function _linkProgram(gl, vs, fs) {
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, "a_pos");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error("Erro ao ligar shaders WebGL2: " + gl.getProgramInfoLog(program));
  }
  return program;
}
