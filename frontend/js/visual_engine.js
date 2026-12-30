/**
 * Motor visual WebGL2 com pipeline Ping-Pong FBO para efeito real de Datamosh,
 * deslocamento por macroblocos e aberração cromática reativa à rede e FFT.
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

  // Respiração subtil com os graves do áudio.
  float pulse = 1.0 - u_bass * (0.02 + glitch * 0.04);
  vec2 freshUv = (uv - 0.5) * pulse + 0.5;

  // Deslocamento por faixas horizontais (scanline tear) em anomalias.
  float timeStep = floor(u_time * (8.0 + glitch * 20.0));
  float bandId = floor(freshUv.y * (16.0 + glitch * 48.0));
  float bandNoise = hash11(bandId * 17.3 + timeStep * 31.7);
  float activeBand = step(1.0 - glitch * 0.55, bandNoise);
  float dispX = (hash11(bandId + timeStep) - 0.5) * (0.015 + glitch * 0.18 + u_mid * 0.05) * activeBand;
  dispX += sin(freshUv.y * 9.0 + u_time * 1.3) * (0.0015 + glitch * 0.01);

  // Aberração cromática RGB na imagem de entrada.
  float chroma = 0.0012 + glitch * 0.022 + u_treble * 0.01;
  vec2 baseShift = vec2(dispX, 0.0);
  float r = sampleBlended(freshUv, baseShift + vec2(chroma, 0.0)).r;
  float g = sampleBlended(freshUv, baseShift).g;
  float b = sampleBlended(freshUv, baseShift - vec2(chroma, 0.0)).b;
  vec3 freshCol = vec3(r, g, b);

  // Vetor de movimento por macroblocos (Datamosh sobre o frame anterior).
  vec2 blockGrid = vec2(26.0, 16.0);
  vec2 blockId = floor(uv * blockGrid);
  float moshTick = floor(u_time * (4.0 + glitch * 10.0));
  float blockRandA = hash21(blockId + moshTick * 0.37);
  float blockRandB = hash21(blockId * 1.7 + moshTick * 0.91);

  // Em anomalia os blocos arrastam e derretem o fotograma anterior pelo ecrã.
  vec2 blockVel = vec2(blockRandA - 0.5, (blockRandB - 0.55) * 0.7) * (0.004 + glitch * 0.038 + u_mid * 0.014);
  vec3 prevCol = texture(u_prevFrame, clamp(uv + blockVel, 0.0, 1.0)).rgb;

  // Quantização discreta nas bordas dos macroblocos durante glitches intensos.
  float quantGate = step(0.55, glitch) * step(0.72, blockRandA);
  prevCol = mix(prevCol, floor(prevCol * 6.0) / 6.0, quantGate * 0.45);

  // Persistência: quase nula em NORMAL (imagem nítida) e alta em ANOMALY (rasto datamosh).
  float blockMask = step(1.0 - (0.15 + glitch * 0.78), blockRandB);
  float keepPrev = mix(0.06, 0.84 + glitch * 0.11, smoothstep(0.18, 0.75, glitch) * blockMask);
  keepPrev *= u_hasPrev;

  vec3 mixed = mix(freshCol, prevCol, clamp(keepPrev, 0.0, 0.95));
  outColor = vec4(mixed, 1.0);
}
`;

// Passo 2 (Ecrã): apresenta o framebuffer final com scanlines, vinheta e flash sem acumular brilho.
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

void main() {
  vec3 col = texture(u_frame, v_uv).rgb;
  float glitch = clamp(u_severity, 0.0, 1.0);

  float timeStep = floor(u_time * 18.0);
  float bandId = floor(v_uv.y * 28.0);
  float spikeFlash = step(0.78, glitch) * step(0.90, hash11(timeStep * 13.1 + bandId));
  col = mix(col, 1.0 - col, spikeFlash * 0.55);

  float scanline = 0.95 + 0.05 * sin(v_uv.y * u_resolution.y * 1.1);
  float dist = distance(v_uv, vec2(0.5));
  float vignette = smoothstep(0.98, 0.28, dist);
  col *= scanline * vignette;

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

    // Troca mais rápida entre imagens da pasta durante anomalias.
    const holdMs = Math.max(450, 4500 - severity * 3800);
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
      gl.clearColor(0, 0, 0, 1);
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
    const modes = ["grid", "rings", "bars"];
    this.textures = modes.map((mode) => {
      const c = document.createElement("canvas");
      c.width = 960;
      c.height = 540;
      const ctx = c.getContext("2d");

      const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
      grad.addColorStop(0, "#09111f");
      grad.addColorStop(1, "#160a24");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, c.width, c.height);

      ctx.strokeStyle = "rgba(34, 211, 238, 0.35)";
      ctx.lineWidth = 2;

      if (mode === "grid") {
        for (let x = 0; x < c.width; x += 48) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, c.height);
          ctx.stroke();
        }
        for (let y = 0; y < c.height; y += 48) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(c.width, y);
          ctx.stroke();
        }
      } else if (mode === "rings") {
        for (let r = 40; r < 520; r += 44) {
          ctx.beginPath();
          ctx.arc(c.width / 2, c.height / 2, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        for (let x = 36; x < c.width; x += 36) {
          const h = 80 + ((x * 13) % 340);
          ctx.fillStyle = x % 72 === 0 ? "rgba(255, 46, 99, 0.38)" : "rgba(34, 211, 238, 0.32)";
          ctx.fillRect(x, (c.height - h) / 2, 18, h);
        }
      }

      return { tex: this._uploadTexture(c), width: c.width, height: c.height };
    });
    this.currentIdx = 0;
    this.nextIdx = 1;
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
