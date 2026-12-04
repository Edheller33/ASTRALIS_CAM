/**
 * @fileoverview Pipeline de procesamiento de video en tiempo real sobre WebGL 2.0 (GLSL ES 3.00).
 * Optimizado para GPUs móviles Mali-G68 MC4 (Galaxy A34 5G).
 * Incluye: Focus Peaking (Sobel), Zebra Stripes, False Color (IRE), Color Grading / Visión Nocturna,
 * Ghost Overlay (alineación temporal) y Larga Exposición Computacional (Ping-Pong FBO).
 *
 * @module webgl/pipeline
 */

export const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aTexCoord;
out vec2 vUv;
void main() {
  vUv = aTexCoord;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uVideoTex;
uniform sampler2D uAccumTex;
uniform sampler2D uGhostTex;

uniform vec2 uTexelSize;
uniform float uTime;

// Modos y controles
uniform int uColorMode;       // 0: Natural, 1: Cine Teal-Orange, 2: B&W Pro, 3: Night Vision Red, 4: False Color IRE
uniform int uFocusPeaking;    // 0/1
uniform float uPeakingThresh; // 0.15 .. 0.60
uniform int uZebras;          // 0/1
uniform float uZebraThresh;   // ~0.94
uniform float uGhostAlpha;    // 0.0 .. 0.85
uniform int uHasGhost;        // 0/1
uniform int uLongExpMode;     // 0: Off, 1: Blend/ND, 2: Light Trails (Max)
uniform float uLongExpWeight; // Peso del frame nuevo en acumulación

float luma709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 applyFalseColor(float l) {
  if (l < 0.04) return vec3(0.18, 0.0, 0.38);       // Negro empastado (violeta)
  if (l < 0.15) return vec3(0.0, 0.25, 0.85);       // Sombras profundas (azul)
  if (l < 0.35) return vec3(0.0, 0.68, 0.68);       // Sombras medias (cian)
  if (l < 0.52) return vec3(0.15, 0.72, 0.22);      // Gris medio / piel (verde)
  if (l < 0.68) return vec3(0.88, 0.82, 0.18);      // Tonos altos (amarillo)
  if (l < 0.88) return vec3(0.95, 0.48, 0.10);      // Altas luces (naranja)
  return vec3(0.96, 0.08, 0.12);                    // Recorte / Clipping (rojo)
}

vec3 applyColorGrade(vec3 c, int mode) {
  if (mode == 1) {
    // Cine Teal & Orange sutil
    float l = luma709(c);
    vec3 shadows = vec3(0.0, 0.16, 0.22);
    vec3 highlights = vec3(1.06, 0.94, 0.80);
    vec3 graded = mix(c + shadows * (1.0 - l) * 0.45, c * highlights, smoothstep(0.35, 0.95, l));
    // Curva S suave
    return clamp(graded * graded * (3.0 - 2.0 * graded) * 0.35 + graded * 0.65, 0.0, 1.0);
  }
  if (mode == 2) {
    // Monocromo alto contraste con filtro amarillo sutil
    float g = dot(c, vec3(0.32, 0.58, 0.10));
    g = smoothstep(0.04, 0.96, g);
    return vec3(g);
  }
  if (mode == 3) {
    // Visión nocturna roja (preserva adaptación pupilar en astrofotografía)
    float g = luma709(c);
    return vec3(g * 0.95, g * 0.05, g * 0.05);
  }
  if (mode == 4) {
    return applyFalseColor(luma709(c));
  }
  return c;
}

void main() {
  vec3 live = texture(uVideoTex, vUv).rgb;
  vec3 base = live;

  if (uLongExpMode == 1) {
    vec3 prev = texture(uAccumTex, vUv).rgb;
    base = mix(prev, live, uLongExpWeight);
  } else if (uLongExpMode == 2) {
    vec3 prev = texture(uAccumTex, vUv).rgb;
    base = max(prev * 0.992, live);
  }

  vec3 color = applyColorGrade(base, uColorMode);

  // Ghost overlay (alineación temporal)
  if (uHasGhost == 1 && uGhostAlpha > 0.01) {
    vec3 ghost = texture(uGhostTex, vUv).rgb;
    color = mix(color, ghost, uGhostAlpha);
  }

  // Focus Peaking (Sobel 3x3 en luminancia sobre la señal en vivo)
  if (uFocusPeaking == 1) {
    vec2 t = uTexelSize;
    float tl = luma709(texture(uVideoTex, vUv + vec2(-t.x, -t.y)).rgb);
    float tc = luma709(texture(uVideoTex, vUv + vec2( 0.0, -t.y)).rgb);
    float tr = luma709(texture(uVideoTex, vUv + vec2( t.x, -t.y)).rgb);
    float ml = luma709(texture(uVideoTex, vUv + vec2(-t.x,  0.0)).rgb);
    float mr = luma709(texture(uVideoTex, vUv + vec2( t.x,  0.0)).rgb);
    float bl = luma709(texture(uVideoTex, vUv + vec2(-t.x,  t.y)).rgb);
    float bc = luma709(texture(uVideoTex, vUv + vec2( 0.0,  t.y)).rgb);
    float br = luma709(texture(uVideoTex, vUv + vec2( t.x,  t.y)).rgb);

    float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    float edge = sqrt(gx * gx + gy * gy);

    if (edge > uPeakingThresh) {
      color = mix(color, vec3(0.0, 1.0, 0.55), 0.85);
    }
  }

  // Zebra Stripes (> 94% IRE)
  if (uZebras == 1) {
    float l = luma709(base);
    if (l >= uZebraThresh) {
      float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) * 0.07 - uTime * 1.8));
      color = mix(color, vec3(1.0, 0.15, 0.20), stripe * 0.75);
    }
  }

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

export const ACCUM_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uVideoTex;
uniform sampler2D uPrevTex;
uniform int uMode; // 1: Blend/ND, 2: Light Trails
uniform float uWeight;
void main() {
  vec3 live = texture(uVideoTex, vUv).rgb;
  vec3 prev = texture(uPrevTex, vUv).rgb;
  vec3 outC = (uMode == 2) ? max(prev * 0.992, live) : mix(prev, live, uWeight);
  fragColor = vec4(outC, 1.0);
}
`;

export class WebGLCameraPipeline {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });

    if (!this.gl) {
      throw new Error("WebGL 2.0 no está disponible en este navegador.");
    }

    this.state = {
      colorMode: 0,
      focusPeaking: false,
      peakingThresh: 0.28,
      zebras: false,
      zebraThresh: 0.94,
      ghostAlpha: 0.0,
      hasGhost: false,
      longExpMode: 0,
      longExpWeight: 0.08,
    };

    this._initGL();
  }

  _compileShader(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Error compilando shader: ${info}`);
    }
    return shader;
  }

  _linkProgram(vsSrc, fsSrc) {
    const gl = this.gl;
    const vs = this._compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Error enlazando programa WebGL: ${info}`);
    }
    return prog;
  }

  _createTexture() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  _initGL() {
    const gl = this.gl;
    this.mainProg = this._linkProgram(VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC);
    this.accumProg = this._linkProgram(VERTEX_SHADER_SRC, ACCUM_FRAGMENT_SHADER_SRC);

    // Quad de pantalla completa (-1..1) con UV invertida verticalmente para video HTML
    const quad = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
      -1,  1, 0, 0,
       1,  1, 1, 0,
    ]);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

    this.videoTex = this._createTexture();
    this.ghostTex = this._createTexture();
    this.pingTex = this._createTexture();
    this.pongTex = this._createTexture();

    this.pingFbo = gl.createFramebuffer();
    this.pongFbo = gl.createFramebuffer();
    this.fboWidth = 0;
    this.fboHeight = 0;
    this.pingIsFront = true;

    // Inicializar textura ghost 1x1 negra
    gl.bindTexture(gl.TEXTURE_2D, this.ghostTex);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255])
    );
  }

  _ensureFboSize(w, h) {
    if (this.fboWidth === w && this.fboHeight === h) return;
    const gl = this.gl;
    this.fboWidth = w;
    this.fboHeight = h;

    for (const [tex, fbo] of [
      [this.pingTex, this.pingFbo],
      [this.pongTex, this.pongFbo],
    ]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Carga una imagen de referencia para Ghost Overlay (alineación temporal).
   * @param {HTMLImageElement | ImageBitmap} imgSource
   */
  setGhostImage(imgSource) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.ghostTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, imgSource);
    this.state.hasGhost = true;
  }

  clearGhostImage() {
    this.state.hasGhost = false;
    this.state.ghostAlpha = 0;
  }

  /**
   * Reinicia el buffer de larga exposición.
   */
  resetLongExposure() {
    const gl = this.gl;
    for (const fbo of [this.pingFbo, this.pongFbo]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Renderiza un frame del elemento <video> al canvas WebGL.
   * @param {HTMLVideoElement} video
   * @param {number} timeSec
   */
  render(video, timeSec) {
    if (video.readyState < 2 || video.videoWidth === 0) return;
    const gl = this.gl;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (this.canvas.width !== vw || this.canvas.height !== vh) {
      this.canvas.width = vw;
      this.canvas.height = vh;
    }
    this._ensureFboSize(vw, vh);

    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    gl.bindVertexArray(this.vao);

    let accumReadTex = this.pingTex;
    if (this.state.longExpMode > 0) {
      const readTex = this.pingIsFront ? this.pingTex : this.pongTex;
      const writeFbo = this.pingIsFront ? this.pongFbo : this.pingFbo;
      const writeTex = this.pingIsFront ? this.pongTex : this.pingTex;

      gl.bindFramebuffer(gl.FRAMEBUFFER, writeFbo);
      gl.viewport(0, 0, vw, vh);
      gl.useProgram(this.accumProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
      gl.uniform1i(gl.getUniformLocation(this.accumProg, "uVideoTex"), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, readTex);
      gl.uniform1i(gl.getUniformLocation(this.accumProg, "uPrevTex"), 1);

      gl.uniform1i(gl.getUniformLocation(this.accumProg, "uMode"), this.state.longExpMode);
      gl.uniform1f(gl.getUniformLocation(this.accumProg, "uWeight"), this.state.longExpWeight);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.pingIsFront = !this.pingIsFront;
      accumReadTex = writeTex;
    }

    // Pase final al canvas visible
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, vw, vh);
    gl.useProgram(this.mainProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uVideoTex"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, accumReadTex);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uAccumTex"), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.ghostTex);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uGhostTex"), 2);

    gl.uniform2f(gl.getUniformLocation(this.mainProg, "uTexelSize"), 1.0 / vw, 1.0 / vh);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "uTime"), timeSec);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uColorMode"), this.state.colorMode);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uFocusPeaking"), this.state.focusPeaking ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "uPeakingThresh"), this.state.peakingThresh);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uZebras"), this.state.zebras ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "uZebraThresh"), this.state.zebraThresh);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "uGhostAlpha"), this.state.ghostAlpha);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uHasGhost"), this.state.hasGhost ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "uLongExpMode"), this.state.longExpMode);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "uLongExpWeight"), this.state.longExpWeight);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
