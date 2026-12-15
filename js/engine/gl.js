// Thin WebGL2 helpers (from v1): programs with reflected uniforms, render targets, brush atlas, noise texture.
import { rng } from './skyworld.js';
export const H = '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2D;\n';
export const VQ = H + 'out vec2 uv;void main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);uv=p*.5+.5;gl_Position=vec4(p,0,1);}';
export function makeGL(gl) {
  const hf = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  const par = (min, wrap = gl.CLAMP_TO_EDGE, mag = gl.LINEAR) => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, min], [gl.TEXTURE_MAG_FILTER, mag], [gl.TEXTURE_WRAP_S, wrap], [gl.TEXTURE_WRAP_T, wrap]]) gl.texParameteri(gl.TEXTURE_2D, k, v); };
  const bind = t => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); };
  function prog(v, f) {
    const p = gl.createProgram(), sh = [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].map(([t, s]) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); gl.attachShader(p, o); return o; });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw Error('shader: ' + gl.getProgramInfoLog(p) + sh.map(o => gl.getShaderInfoLog(o)).join(''));
    sh.forEach(o => gl.deleteShader(o));
    const u = {}; for (let i = (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0) - 1; i >= 0; i--) { const a = gl.getActiveUniform(p, i); u[a.name.replace('[0]', '')] = [gl.getUniformLocation(p, a.name), a.type]; }
    return { p, u };
  }
  function use(p, vals) {
    gl.useProgram(p.p); let unit = 0;
    for (const n in p.u) {
      const [l, t] = p.u[n], v = vals[n]; if (v === undefined) throw Error('uniform ' + n);
      if (t === gl.SAMPLER_2D) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v); gl.uniform1i(l, unit++); }
      else if (t === gl.FLOAT) gl.uniform1f(l, v); else if (t === gl.INT) gl.uniform1i(l, v);
      else if (t === gl.FLOAT_VEC2) gl.uniform2fv(l, v); else if (t === gl.FLOAT_VEC3) gl.uniform3fv(l, v); else gl.uniform4fv(l, v);
    }
  }
  function target(w, h, n = 1, half = false, mip = false) {
    const t = [], f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    for (let i = 0; i < n; i++) {
      const x = gl.createTexture(); t.push(x); bind(x);
      gl.texStorage2D(gl.TEXTURE_2D, mip ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, half && hf ? gl.RGBA16F : gl.RGBA8, w, h);
      par(mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, x, 0);
    }
    gl.drawBuffers(t.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); return { t, f, w, h };
  }
  const free = r => { r.t.forEach(t => gl.deleteTexture(t)); gl.deleteFramebuffer(r.f); };
  function data(w, h, px, filter, wrap) {           // small RGBA8 data texture, row 0 = first row of px
    const t = gl.createTexture(); bind(t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, px); par(filter || gl.LINEAR, wrap); return t;
  }
  function upload(t, w, h, px) { bind(t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); }
  function makeBrush() { // v1's four brush prints: R = coverage, G = paint height
    const w = 256, h = 256, d = new Uint8Array(w * h * 4), rnd = rng(11), c01 = v => Math.max(0, Math.min(1, v));
    for (let b = 0; b < 4; b++) {
      const br = [], ends = [], e2 = []; for (let i = 0; i < 64; i++) { br.push(rnd()); ends.push(rnd()); e2.push(rnd()); }
      const sm = (a, y) => { const i = Math.floor(y), f = y - i, g = f * f * (3 - 2 * f); return a[i & 63] * (1 - g) + a[(i + 1) & 63] * g; };
      for (let y = 0; y < 64; y++) for (let x = 0; x < w; x++) {
        const u = x / (w - 1) * 2 - 1, v = (y + .5) / 64 * 2 - 1, yy = y / 64, s = sm(br, yy * 17) * .65 + sm(br, yy * 37 + 9) * .35;
        const l = .9 - .3 * sm(ends, yy * 9), r = .95 - .42 * sm(e2, yy * 13);
        let a = Math.min(1, (u + l + .05) / .12) * Math.min(1, (r - u + .05) / .2);
        const taper = .9 - .22 * Math.max(0, u) - .12 * Math.sin(x * .03 + b * 2); a = Math.min(a, (taper - Math.abs(v)) / .16 + .1);
        a -= Math.max(0, (u - .25) / .75) * Math.max(0, .75 - s) * 1.3;
        const rim = Math.exp(-Math.pow((Math.abs(v) - taper * .78) / .13, 2));
        const o = ((b * 64 + y) * w + x) * 4; d[o] = 255 * c01(a); d[o + 1] = 255 * c01(.28 + .5 * s + .32 * rim + .22 * Math.exp(-Math.pow((u - r + .12) / .12, 2))) * c01(a * 1.6); d[o + 3] = 255;
      }
    }
    const t = data(w, h, d, gl.LINEAR_MIPMAP_LINEAR); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 3); return t;
  }
  function makeNoise() { const n = 128, d = new Uint8Array(n * n * 4), r = rng(5); for (let i = 0; i < d.length; i++) d[i] = 255 * r(); return data(n, n, d, gl.LINEAR, gl.REPEAT); }
  return { hf, par, bind, prog, use, target, free, data, upload, makeBrush, makeNoise };
}
