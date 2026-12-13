// Small WebGL1 helpers shared by the hero scenes. No dependencies.

export type GL = WebGLRenderingContext;

export const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/** Prefix for every fragment shader: highp where the GPU has it, plus shared noise. */
export const FRAGMENT_PRELUDE = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm3(vec2 p) {
  float s = 0.0; float a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = ROT * p; a *= 0.5; }
  return s / 0.875;
}
float fbm5(vec2 p) {
  float s = 0.0; float a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = ROT * p; a *= 0.5; }
  return s / 0.96875;
}
`;

/** KHR_parallel_shader_compile: COMPLETION_STATUS_KHR. */
const COMPLETION_STATUS_KHR = 0x91b1;

export interface Program {
  program: WebGLProgram;
  /** True once compiling and linking have finished (at once without KHR_parallel_shader_compile). Never blocks. */
  settled(): boolean;
  /** Throws with the info logs if the link failed. Call after settled(). */
  check(): void;
  /** Uniform locations, resolved once after check(). */
  locate<K extends string>(names: readonly K[]): Record<K, WebGLUniformLocation | null>;
  dispose(): void;
}

/**
 * Starts compiling and linking without waiting for the result. With KHR_parallel_shader_compile the driver compiles
 * in the background and settled() polls COMPLETION_STATUS_KHR; status and info logs are only read on failure.
 */
export function createProgram(gl: GL, fragmentBody: string): Program {
  const parallel = !!gl.getExtension('KHR_parallel_shader_compile');
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vs || !fs || !program) throw new Error('scene: could not create a shader program');
  gl.shaderSource(vs, VERTEX_SHADER);
  gl.shaderSource(fs, FRAGMENT_PRELUDE + fragmentBody);
  gl.compileShader(vs);
  gl.compileShader(fs);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  let checked = false;
  return {
    program,
    settled() {
      return !parallel || checked || !!gl.getProgramParameter(program, COMPLETION_STATUS_KHR);
    },
    check() {
      if (checked) return;
      if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
        const log = [gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs), gl.getProgramInfoLog(program)].filter(Boolean).join(' | ');
        throw new Error(`scene: shader program failed: ${log}`);
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      checked = true;
    },
    locate(names) {
      const out = {} as Record<(typeof names)[number], WebGLUniformLocation | null>;
      for (const name of names) out[name] = gl.getUniformLocation(program, name);
      return out;
    },
    dispose() {
      gl.deleteProgram(program);
      if (!checked) { gl.deleteShader(vs); gl.deleteShader(fs); }
    },
  };
}

/** One full-screen triangle pair bound to attribute 0. */
export function createQuad(gl: GL): { draw(): void; dispose(): void } {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  return {
    draw() {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    },
    dispose() { gl.deleteBuffer(buffer); },
  };
}

export interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
  dispose(): void;
}

/** An RGBA8 render target (non power of two: clamp, no mipmaps; linear unless `filter` says otherwise). */
export function createTarget(gl: GL, width: number, height: number, filter?: number): Target {
  const texture = createTexture(gl, filter ?? gl.LINEAR, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) throw new Error('scene: createFramebuffer failed');
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {
    texture, framebuffer, width, height,
    dispose() { gl.deleteFramebuffer(framebuffer); gl.deleteTexture(texture); },
  };
}

export function createTexture(gl: GL, filter: number, wrap: number): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('scene: createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return texture;
}

export function bindTexture(gl: GL, unit: number, texture: WebGLTexture, location: WebGLUniformLocation | null): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(location, unit);
}
