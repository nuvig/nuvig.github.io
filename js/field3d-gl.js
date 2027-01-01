// field3d-gl.js — the small WebGL2 layer under field3d.html: matrix math,
// shader programs, and mesh / instancing helpers. No dependencies.
//
// World frame everywhere: x east, y north, z up, metres.

window.F3DGL = (function () {
  'use strict';

  // ------------------------------------------------------------------ math
  // 4×4 matrices are column-major Float32Array(16), as WebGL wants them.
  const M = {
    ident() { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
    mul(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
      return o;
    },
    perspective(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
      m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1;
      m[14] = 2 * far * near / (near - far);
      return m;
    },
    ortho(l, r, b, t, n, f) {
      const m = new Float32Array(16);
      m[0] = 2 / (r - l); m[5] = 2 / (t - b); m[10] = -2 / (f - n);
      m[12] = -(r + l) / (r - l); m[13] = -(t + b) / (t - b); m[14] = -(f + n) / (f - n); m[15] = 1;
      return m;
    },
    lookAt(eye, at, up) {
      let fx = at[0] - eye[0], fy = at[1] - eye[1], fz = at[2] - eye[2];
      let l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l;
      let sx = fy * up[2] - fz * up[1], sy = fz * up[0] - fx * up[2], sz = fx * up[1] - fy * up[0];
      l = Math.hypot(sx, sy, sz) || 1; sx /= l; sy /= l; sz /= l;
      const ux = sy * fz - sz * fy, uy = sz * fx - sx * fz, uz = sx * fy - sy * fx;
      const m = new Float32Array(16);
      m[0] = sx; m[4] = sy; m[8] = sz; m[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
      m[1] = ux; m[5] = uy; m[9] = uz; m[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
      m[2] = -fx; m[6] = -fy; m[10] = -fz; m[14] = fx * eye[0] + fy * eye[1] + fz * eye[2];
      m[15] = 1;
      return m;
    },
    // model matrix from three basis columns + translation (+ uniform scale)
    basis(x, y, z, t, s) {
      const m = new Float32Array(16);
      m[0] = x[0] * s; m[1] = x[1] * s; m[2] = x[2] * s;
      m[4] = y[0] * s; m[5] = y[1] * s; m[6] = y[2] * s;
      m[8] = z[0] * s; m[9] = z[1] * s; m[10] = z[2] * s;
      m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
      return m;
    },
    // clip-space [x, y, z, w] of a world point
    project(vp, p) {
      return [
        vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12],
        vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13],
        vp[2] * p[0] + vp[6] * p[1] + vp[10] * p[2] + vp[14],
        vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15],
      ];
    },
  };

  // --------------------------------------------------------------- shaders
  const LIGHT = `
    uniform vec3 uSun, uSunCol, uSkyCol, uGndCol, uFogCol, uEye;
    uniform float uFogD;
    uniform mat4 uShadowVP;
    uniform highp sampler2DShadow uShadow;
    float shadowAt(vec3 wp, float ndl) {
      vec4 sc = uShadowVP * vec4(wp, 1.0);
      vec3 p = sc.xyz / sc.w * 0.5 + 0.5;
      if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z > 1.0) return 1.0;
      float bias = mix(0.0030, 0.0009, ndl);
      vec2 tx = 1.0 / vec2(textureSize(uShadow, 0));
      float s = 0.0;
      for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
        s += texture(uShadow, vec3(p.xy + vec2(float(i), float(j)) * tx, p.z - bias));
      vec2 e = abs(p.xy - 0.5) * 2.0;
      return mix(s / 9.0, 1.0, smoothstep(0.8, 1.0, max(e.x, e.y)));
    }
    vec3 lit(vec3 albedo, vec3 n, vec3 wp) {
      float ndl = max(dot(n, uSun), 0.0);
      float sh = ndl > 0.0 ? shadowAt(wp, ndl) : 1.0;
      vec3 amb = mix(uGndCol, uSkyCol, n.z * 0.5 + 0.5);
      return albedo * (amb + uSunCol * ndl * sh);
    }
    vec3 fogged(vec3 c, vec3 wp) {
      return mix(c, uFogCol, 1.0 - exp(-distance(wp, uEye) * uFogD));
    }`;

  const SRC = {
    sky: {
      vs: `#version 300 es
        in vec2 aPos; out vec2 vNdc;
        void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.9999, 1.0); }`,
      fs: `#version 300 es
        precision highp float;
        in vec2 vNdc; out vec4 o;
        uniform vec3 uR, uU, uF, uSun, uFogCol, uZenith; uniform vec2 uTan;
        void main() {
          vec3 d = normalize(uF + vNdc.x * uTan.x * uR + vNdc.y * uTan.y * uU);
          float t = clamp(d.z, 0.0, 1.0);
          vec3 c = mix(uFogCol, uZenith, pow(t, 0.5));
          float s = max(dot(d, uSun), 0.0);
          c += vec3(1.0, 0.9, 0.7) * (pow(s, 900.0) * 1.5 + pow(s, 24.0) * 0.16);
          o = vec4(c, 1.0);
        }`,
    },
    terrain: {
      vs: `#version 300 es
        in vec3 aPos; in vec3 aNor;
        uniform mat4 uVP;
        out vec3 vWp; out vec3 vNor;
        void main() { vWp = aPos; vNor = aNor; gl_Position = uVP * vec4(aPos, 1.0); }`,
      fs: `#version 300 es
        precision highp float;
        in vec3 vWp; in vec3 vNor; out vec4 o;
        uniform sampler2D uWide, uNear;
        uniform float uHalf, uNearHalf;
        uniform vec3 uFarCol;
        ${LIGHT}
        void main() {
          vec2 uw = vec2(vWp.x + uHalf, uHalf - vWp.y) / (2.0 * uHalf);
          vec3 c = texture(uWide, uw).rgb;
          float m = max(abs(vWp.x), abs(vWp.y));
          float tn = 1.0 - smoothstep(uNearHalf * 0.86, uNearHalf * 0.98, m);
          if (tn > 0.0) {
            vec2 un = vec2(vWp.x + uNearHalf, uNearHalf - vWp.y) / (2.0 * uNearHalf);
            c = mix(c, texture(uNear, un).rgb, tn);
          }
          // shoreline: wet sand just above the water, mud below it
          c = mix(c, vec3(0.50, 0.47, 0.36), (1.0 - smoothstep(0.05, 0.42, vWp.z)) * 0.8);
          c = mix(c, vec3(0.13, 0.19, 0.20), 1.0 - smoothstep(-1.0, 0.0, vWp.z));
          c = mix(c, uFarCol, smoothstep(uHalf - 520.0, uHalf - 40.0, m));
          o = vec4(fogged(lit(c, normalize(vNor), vWp), vWp), 1.0);
        }`,
    },
    mesh: {
      vs: `#version 300 es
        in vec3 aPos; in vec3 aNor; in vec4 aCol;
        uniform mat4 uVP, uModel;
        out vec3 vWp; out vec3 vNor; out vec4 vCol;
        void main() {
          vec4 w = uModel * vec4(aPos, 1.0);
          vWp = w.xyz; vNor = mat3(uModel) * aNor; vCol = aCol;
          gl_Position = uVP * w;
        }`,
      fs: `#version 300 es
        precision highp float;
        in vec3 vWp; in vec3 vNor; in vec4 vCol; out vec4 o;
        uniform vec4 uTint;      // rgb multiplies, a > 0 forces emissive
        ${LIGHT}
        void main() {
          vec3 a = vCol.rgb * uTint.rgb;
          float em = max(1.0 - vCol.a, uTint.a);       // alpha 0 in the buffer = emissive
          vec3 c = mix(lit(a, normalize(vNor), vWp), a, em);
          o = vec4(fogged(c, vWp), 1.0);
        }`,
    },
    tex: {
      vs: `#version 300 es
        in vec3 aPos; in vec2 aUV;
        uniform mat4 uVP;
        out vec3 vWp; out vec2 vUV;
        void main() { vWp = aPos; vUV = aUV; gl_Position = uVP * vec4(aPos, 1.0); }`,
      fs: `#version 300 es
        precision highp float;
        in vec3 vWp; in vec2 vUV; out vec4 o;
        uniform sampler2D uTex;
        ${LIGHT}
        void main() {
          vec3 c = texture(uTex, vUV).rgb;
          o = vec4(fogged(lit(c, vec3(0.0, 0.0, 1.0), vWp), vWp), 1.0);
        }`,
    },
    tree: {
      vs: `#version 300 es
        in vec4 aPos;            // unit mesh; w = 1 on the trunk
        in vec3 aNor;
        in vec3 iPos; in vec3 iDim; in vec3 iTint;   // iDim = radius, height, yaw
        uniform mat4 uVP;
        out vec3 vWp; out vec3 vNor; out vec3 vCol;
        void main() {
          float c = cos(iDim.z), s = sin(iDim.z);
          vec2 q = vec2(aPos.x * c - aPos.y * s, aPos.x * s + aPos.y * c);
          vec2 n2 = vec2(aNor.x * c - aNor.y * s, aNor.x * s + aNor.y * c);
          vWp = iPos + vec3(q * iDim.x, aPos.z * iDim.y);
          vNor = normalize(vec3(n2 / iDim.x, aNor.z / iDim.y) * iDim.x);
          vCol = aPos.w > 0.5 ? vec3(0.17, 0.14, 0.12) : iTint * (0.5 + 0.62 * aPos.z);
          gl_Position = uVP * vec4(vWp, 1.0);
        }`,
      fs: `#version 300 es
        precision highp float;
        in vec3 vWp; in vec3 vNor; in vec3 vCol; out vec4 o;
        ${LIGHT}
        void main() { o = vec4(fogged(lit(vCol, normalize(vNor), vWp), vWp), 1.0); }`,
    },
    water: {
      vs: `#version 300 es
        in vec3 aPos; uniform mat4 uVP; out vec3 vWp;
        void main() { vWp = aPos; gl_Position = uVP * vec4(aPos, 1.0); }`,
      fs: `#version 300 es
        precision highp float;
        in vec3 vWp; out vec4 o;
        uniform vec3 uEye, uSun, uFogCol, uZenith; uniform float uFogD, uTime, uHalf;
        void main() {
          vec2 p = vWp.xy;
          float t = uTime;
          vec2 g = vec2(0.0);
          g += vec2(0.8, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 0.21 + t * 1.1);
          g += vec2(-0.5, 0.86) * cos(dot(p, vec2(-0.5, 0.86)) * 0.37 + t * 1.6) * 0.7;
          g += vec2(0.2, -0.98) * cos(dot(p, vec2(0.2, -0.98)) * 0.9 + t * 2.3) * 0.4;
          float d = distance(vWp, uEye);
          vec3 n = normalize(vec3(g * 0.035 / (1.0 + d * 0.0012), 1.0));
          vec3 v = normalize(uEye - vWp);
          float fr = pow(1.0 - max(dot(n, v), 0.0), 4.0);
          vec3 r = reflect(-v, n);
          vec3 sky = mix(uFogCol, uZenith, pow(clamp(r.z, 0.0, 1.0), 0.5));
          vec3 c = mix(vec3(0.10, 0.20, 0.24), sky, 0.25 + 0.7 * fr);
          c += vec3(1.0, 0.92, 0.75) * pow(max(dot(r, uSun), 0.0), 260.0) * 0.9;
          c = mix(c, uFogCol, 1.0 - exp(-d * uFogD));
          float m = max(abs(p.x), abs(p.y));
          o = vec4(c, 0.86 * (1.0 - smoothstep(uHalf - 560.0, uHalf - 240.0, m)));
        }`,
    },
    // camera-facing thick lines, one instance per segment
    line: {
      vs: `#version 300 es
        in vec2 aQuad;           // x 0..1 along, y -1..1 across
        in vec3 iA; in vec3 iB; in vec4 iCol;
        uniform mat4 uVP; uniform vec2 uView; uniform float uWidth, uCap;
        out vec4 vCol; out float vEdge;
        void main() {
          vec4 a = uVP * vec4(iA, 1.0), b = uVP * vec4(iB, 1.0);
          float eps = 0.05;
          if (a.w < eps && b.w < eps) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          if (a.w < eps) a = mix(a, b, (eps - a.w) / (b.w - a.w));
          if (b.w < eps) b = mix(b, a, (eps - b.w) / (a.w - b.w));
          vec2 sa = a.xy / a.w * uView, sb = b.xy / b.w * uView;
          vec2 dir = sb - sa; float l = length(dir);
          dir = l > 1e-5 ? dir / l : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          vec4 p = mix(a, b, aQuad.x);
          vec2 off = nrm * aQuad.y * uWidth + dir * (aQuad.x * 2.0 - 1.0) * uWidth * uCap;
          p.xy += off / uView * p.w;
          vCol = iCol; vEdge = aQuad.y;
          gl_Position = p;
        }`,
      fs: `#version 300 es
        precision highp float;
        in vec4 vCol; in float vEdge; out vec4 o;
        uniform float uAlpha;
        void main() { o = vec4(vCol.rgb, vCol.a * uAlpha * (1.0 - smoothstep(0.55, 1.0, abs(vEdge)))); }`,
    },
    // flat translucent geometry (pattern curtain, ground shadows)
    flat: {
      vs: `#version 300 es
        in vec3 aPos; in vec4 aCol;
        uniform mat4 uVP, uModel; out vec4 vCol;
        void main() { vCol = aCol; gl_Position = uVP * uModel * vec4(aPos, 1.0); }`,
      fs: `#version 300 es
        precision highp float;
        in vec4 vCol; out vec4 o; uniform float uAlpha;
        void main() { o = vec4(vCol.rgb, vCol.a * uAlpha); }`,
    },
    depthMesh: {
      vs: `#version 300 es
        in vec3 aPos; uniform mat4 uVP, uModel;
        void main() { gl_Position = uVP * uModel * vec4(aPos, 1.0); }`,
      fs: `#version 300 es
        precision highp float; void main() {}`,
    },
    depthTree: {
      vs: `#version 300 es
        in vec4 aPos; in vec3 iPos; in vec3 iDim; uniform mat4 uVP;
        void main() {
          float c = cos(iDim.z), s = sin(iDim.z);
          vec2 q = vec2(aPos.x * c - aPos.y * s, aPos.x * s + aPos.y * c);
          gl_Position = uVP * vec4(iPos + vec3(q * iDim.x, aPos.z * iDim.y), 1.0);
        }`,
      fs: `#version 300 es
        precision highp float; void main() {}`,
    },
  };

  const ATTR = { aPos: 0, aNor: 1, aCol: 2, aUV: 3, iPos: 4, iDim: 5, iTint: 6, aQuad: 7, iA: 8, iB: 9, iCol: 10 };

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error('shader: ' + gl.getShaderInfoLog(s) + '\n' + src);
    }
    return s;
  }

  // -> { prog, u: {name: location}, a: {name: location} }
  function program(gl, name) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, SRC[name].vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, SRC[name].fs));
    // fixed locations, so one VAO serves a colour program and its depth-only twin
    for (const k in ATTR) gl.bindAttribLocation(p, ATTR[k], k);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link ' + name + ': ' + gl.getProgramInfoLog(p));
    const u = {}, a = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      u[info.name] = gl.getUniformLocation(p, info.name);
    }
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i < n; i++) {
      const info = gl.getActiveAttrib(p, i);
      a[info.name] = gl.getAttribLocation(p, info.name);
    }
    return { prog: p, u, a, name };
  }

  function buffer(gl, data, target, usage) {
    const b = gl.createBuffer();
    gl.bindBuffer(target || gl.ARRAY_BUFFER, b);
    gl.bufferData(target || gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
    return b;
  }

  // Bind attributes of one interleaved-or-not buffer into the current VAO.
  // spec: [[location, size, glType, normalized, stride, offset, divisor], …]
  function attribs(gl, buf, spec) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    for (const [loc, size, type, norm, stride, offset, div] of spec) {
      if (loc === undefined || loc < 0) continue;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, !!norm, stride || 0, offset || 0);
      if (div) gl.vertexAttribDivisor(loc, div);
    }
  }

  // Growable builder for "mesh" geometry: position, normal, rgba colour.
  function MeshBuilder() {
    let cap = 1 << 14, n = 0;
    let pos = new Float32Array(cap * 3), nor = new Float32Array(cap * 3), col = new Uint8Array(cap * 4);
    function grow() {
      cap *= 2;
      const p = new Float32Array(cap * 3), q = new Float32Array(cap * 3), c = new Uint8Array(cap * 4);
      p.set(pos); q.set(nor); c.set(col); pos = p; nor = q; col = c;
    }
    const api = {
      get count() { return n; },
      vert(p, nx, ny, nz, c) {
        if (n >= cap) grow();
        pos[n * 3] = p[0]; pos[n * 3 + 1] = p[1]; pos[n * 3 + 2] = p[2];
        nor[n * 3] = nx; nor[n * 3 + 1] = ny; nor[n * 3 + 2] = nz;
        col[n * 4] = c[0]; col[n * 4 + 1] = c[1]; col[n * 4 + 2] = c[2]; col[n * 4 + 3] = c.length > 3 ? c[3] : 255;
        n++;
      },
      // flat-shaded triangle, counter-clockwise seen from outside
      tri(a, b, c, colr) {
        let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
        let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
        let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        api.vert(a, nx, ny, nz, colr); api.vert(b, nx, ny, nz, colr); api.vert(c, nx, ny, nz, colr);
      },
      quad(a, b, c, d, colr) { api.tri(a, b, c, colr); api.tri(a, c, d, colr); },
      // hexahedron from 8 corners: bottom ring p0..p3 (ccw from above), top ring p4..p7
      hexa(p, colr, top, bottomToo) {
        api.quad(p[0], p[1], p[5], p[4], colr); api.quad(p[1], p[2], p[6], p[5], colr);
        api.quad(p[2], p[3], p[7], p[6], colr); api.quad(p[3], p[0], p[4], p[7], colr);
        api.quad(p[4], p[5], p[6], p[7], top || colr);
        if (bottomToo) api.quad(p[3], p[2], p[1], p[0], colr);
      },
      // axis-aligned box in a local frame given by origin o and unit axes ex, ey (z up)
      box(o, ex, ey, x0, x1, y0, y1, z0, z1, colr, top, bottomToo) {
        const P = (x, y, z) => [o[0] + ex[0] * x + ey[0] * y, o[1] + ex[1] * x + ey[1] * y, o[2] + z];
        api.hexa([P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0),
                  P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], colr, top, bottomToo);
      },
      arrays() { return { pos: pos.subarray(0, n * 3), nor: nor.subarray(0, n * 3), col: col.subarray(0, n * 4), count: n }; },
    };
    return api;
  }

  // Upload a MeshBuilder as a VAO for the given programs' shared attribute names.
  function meshVAO(gl, prog, mb, usage) {
    const a = mb.arrays();
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const bp = buffer(gl, a.pos, gl.ARRAY_BUFFER, usage), bn = buffer(gl, a.nor, gl.ARRAY_BUFFER, usage),
          bc = buffer(gl, a.col, gl.ARRAY_BUFFER, usage);
    attribs(gl, bp, [[prog.a.aPos, 3, gl.FLOAT]]);
    attribs(gl, bn, [[prog.a.aNor, 3, gl.FLOAT]]);
    attribs(gl, bc, [[prog.a.aCol, 4, gl.UNSIGNED_BYTE, true]]);
    gl.bindVertexArray(null);
    return { vao, count: a.count, bp, bn, bc };
  }

  function canvasTexture(gl, canvas, aniso) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const ext = gl.getExtension('EXT_texture_filter_anisotropic');
    if (ext) {
      gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT,
        Math.min(aniso || 8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    }
    return t;
  }

  function shadowTarget(gl, size) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb, size };
  }

  // Ear-clipping triangulation of a simple polygon ([[x, y], …], either winding)
  // -> flat index list.
  function triangulate(poly) {
    const n = poly.length, out = [];
    if (n < 3) return out;
    let area = 0;
    for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(area > 0 ? i : n - 1 - i);
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let guard = n * n + 16;
    while (idx.length > 3 && guard-- > 0) {
      let cut = false;
      for (let i = 0; i < idx.length; i++) {
        const i0 = idx[(i + idx.length - 1) % idx.length], i1 = idx[i], i2 = idx[(i + 1) % idx.length];
        const a = poly[i0], b = poly[i1], c = poly[i2];
        if (cross(a, b, c) <= 1e-9) continue;
        let ok = true;
        for (const j of idx) {
          if (j === i0 || j === i1 || j === i2) continue;
          const p = poly[j];
          if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) { ok = false; break; }
        }
        if (!ok) continue;
        out.push(i0, i1, i2);
        idx.splice(i, 1);
        cut = true;
        break;
      }
      if (!cut) idx.splice(0, 1);       // degenerate: drop a vertex and carry on
    }
    if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
    return out;
  }

  return { M, program, buffer, attribs, MeshBuilder, meshVAO, canvasTexture, shadowTarget, triangulate };
})();
