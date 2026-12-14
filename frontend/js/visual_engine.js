/** Motor visual WebGL2 com shaders GLSL determinísticos reativos a rede e FFT. */

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_texA;
uniform sampler2D u_texB;
uniform vec2 u_texASize;
uniform vec2 u_texBSize;
uniform vec2 u_resolution;
uniform float u_mix;
uniform float u_time;
uniform float u_severity;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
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
  // Inverte eixo Y para orientação padrão de imagens 2D.
  uvA.y = 1.0 - uvA.y;
  uvB.y = 1.0 - uvB.y;
  vec3 colA = texture(u_texA, clamp(uvA, 0.0, 1.0)).rgb;
  vec3 colB = texture(u_texB, clamp(uvB, 0.0, 1.0)).rgb;
  return mix(colA, colB, u_mix);
}

void main() {
  vec2 uv = v_uv;
  float glitch = clamp(u_severity, 0.0, 1.0);

  // Respiração subtil com graves do áudio.
  float pulse = 1.0 - u_bass * (0.025 + glitch * 0.04);
  uv = (uv - 0.5) * pulse + 0.5;

  // Deslocamento horizontal por bandas (scanline glitch) em anomalias.
  float timeStep = floor(u_time * (8.0 + glitch * 22.0));
  float bandId = floor(uv.y * (18.0 + glitch * 52.0));
  float bandNoise = hash11(bandId * 17.3 + timeStep * 31.7);
  float activeBand = step(1.0 - glitch * 0.58, bandNoise);
  float dispX = (hash11(bandId + timeStep) - 0.5) * (0.02 + glitch * 0.22 + u_mid * 0.06) * activeBand;

  // Micro-ondulação orgânica contínua.
  dispX += sin(uv.y * 10.0 + u_time * 1.4) * (0.002 + glitch * 0.012);

  // Aberração cromática RGB proporcional à severidade e agudos.
  float chroma = 0.0015 + glitch * 0.028 + u_treble * 0.012;
  vec2 baseShift = vec2(dispX, 0.0);
  float r = sampleBlended(uv, baseShift + vec2(chroma, 0.0)).r;
  float g = sampleBlended(uv, baseShift).g;
  float b = sampleBlended(uv, baseShift - vec2(chroma, 0.0)).b;
  vec3 col = vec3(r, g, b);

  // Flash de inversão discreta em picos severos.
  float spikeFlash = step(0.76, glitch) * step(0.88, hash11(timeStep * 13.1 + bandId));
  col = mix(col, 1.0 - col, spikeFlash * 0.7);

  // Scanlines subtis e vinheta.
  float scanline = 0.94 + 0.06 * sin(uv.y * u_resolution.y * 1.1);
  float dist = distance(v_uv, vec2(0.5));
  float vignette = smoothstep(0.95, 0.25, dist);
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

    this._initPipeline();
    this._createFallbackTextures();
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.floor(this.canvas.clientWidth * dpr);
    const height = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = Math.max(1, width);
      this.canvas.height = Math.max(1, height);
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
    return loaded.length;
  }

  render(nowMs, telemetry, bands) {
    const gl = this.gl;
    if (this.textures.length === 0) return;

    const isThrottled = telemetry.state === "THROTTLED";
    const severity = isThrottled ? Math.min(0.85, telemetry.severity ?? 0.85) : (telemetry.severity ?? 0);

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

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, itemA.tex);
    gl.uniform1i(this.locs.texA, 0);
    gl.uniform2f(this.locs.texASize, itemA.width, itemA.height);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, itemB.tex);
    gl.uniform1i(this.locs.texB, 1);
    gl.uniform2f(this.locs.texBSize, itemB.width, itemB.height);

    gl.uniform2f(this.locs.resolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.locs.mix, this.mixProgress);
    gl.uniform1f(this.locs.time, nowMs * 0.001);
    gl.uniform1f(this.locs.severity, severity);
    gl.uniform1f(this.locs.bass, bands.bass);
    gl.uniform1f(this.locs.mid, bands.mid);
    gl.uniform1f(this.locs.treble, bands.treble);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _initPipeline() {
    const gl = this.gl;
    const vs = _compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = _compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error("Erro ao ligar shaders WebGL2: " + gl.getProgramInfoLog(program));
    }
    this.program = program;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;

    this.locs = {
      texA: gl.getUniformLocation(program, "u_texA"),
      texB: gl.getUniformLocation(program, "u_texB"),
      texASize: gl.getUniformLocation(program, "u_texASize"),
      texBSize: gl.getUniformLocation(program, "u_texBSize"),
      resolution: gl.getUniformLocation(program, "u_resolution"),
      mix: gl.getUniformLocation(program, "u_mix"),
      time: gl.getUniformLocation(program, "u_time"),
      severity: gl.getUniformLocation(program, "u_severity"),
      bass: gl.getUniformLocation(program, "u_bass"),
      mid: gl.getUniformLocation(program, "u_mid"),
      treble: gl.getUniformLocation(program, "u_treble"),
    };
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
