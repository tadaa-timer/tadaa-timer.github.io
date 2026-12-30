// The "Car race" background: a 3D race drawn with WebGL2, no libraries.
//
// Ziggy, a cartoon race car in the chosen theme color, waits on the start
// line, races three rivals during the countdown and crosses the finish line
// exactly at zero, while the day slowly turns into evening. ambient.js calls
// show(), hide() and draw().
//
// How it works:
// - The track is straight. The vertex shader bends everything that is further
//   away, which looks like curves and hills. The hero is always at z = 0 and
//   the world moves past; +z is the driving direction, 1 unit is about 1 m.
// - All shapes are built in code from a few helpers (Mesh). Decals such as the
//   grin, stripes and numbers are drawn on a 2D canvas and projected on the car.
// - Each vertex has a material number (MAT) that the shader switches on.

const Race = (() => {
  const canvas = document.getElementById("race");

  const SPEED = 38; // units per second
  const SPEED_UP = 1.2; // seconds, roughly, to get going
  const SLOW_DOWN = 0.8; // same, for braking after the finish
  const NOSE = 2.3; // from the middle of the car to its nose
  const CHUNK = 60; // length of a piece of scenery
  const PATTERN = 240; // the ground pattern repeats after this distance

  const PAINT = {
    blue: "#0f5fe6",
    pink: "#f2459a",
    red: "#dd1a26",
    green: "#12a046",
  };
  // lane: x position; from/to: distance to the hero at the start and finish.
  const RIVALS = [
    { paint: "#f7a800", trim: "#3b2a7a", number: "3", lane: -1.9, from: -3.5, to: -9, scale: [1.02, 1.12, 0.92] },
    { paint: "#7440dd", trim: "#ffd43b", number: "12", lane: -5, from: -7, to: -15, scale: [0.97, 0.93, 1.04] },
    { paint: "#12b3ad", trim: "#ff6b4a", number: "8", lane: -1.7, from: -13, to: -21, scale: [1.05, 1.02, 0.97] },
  ];

  const MAT = {
    matte: 0,
    paint: 1, // car body: paint color, decals, dark wheel arches
    cabin: 2, // paint color with windows
    gloss: 3, // shiny, in the vertex color
    textured: 4, // signs, from the sign texture
    eye: 5,
    light: 6, // glows, brighter in the evening
    ground: 7,
    crowd: 8, // jumps up and down
    lid: 9, // shiny, in the paint color
    wheel: 10,
  };

  // ---- Math ----

  const rnd = (min, max) => Math.random() * (max - min) + min;
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const mix = (a, b, f) => a + (b - a) * f;
  const mix3 = (a, b, f) => a.map((v, i) => mix(v, b[i], f));
  const smooth = (a, b, v) => {
    const f = clamp((v - a) / (b - a), 0, 1);
    return f * f * (3 - 2 * f);
  };
  const normalize = (v) => {
    const l = Math.hypot(...v) || 1;
    return v.map((c) => c / l);
  };
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const srgb = (hex) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = (hex) => srgb(hex).map((v) => v ** 2.2);

  // Repeatable "random" number from 0 to 1 for an integer.
  const hash = (n) => {
    const v = Math.sin(n * 127.1 + 11.7) * 43758.5453;
    return v - Math.floor(v);
  };

  // 4x4 matrices, column by column as WebGL wants them.
  const mul = (a, b) => {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++)
        for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
  };
  const move = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const scale = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
  const rotX = (a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  };
  const rotY = (a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  };
  const rotZ = (a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  };
  const chain = (...m) => m.reduce(mul);

  // Camera axes when looking from `eye` to `at`.
  const axes = (eye, at) => {
    const back = normalize([eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]]);
    const right = normalize(cross([0, 1, 0], back));
    return { right, up: cross(back, right), back };
  };
  const lookAt = (eye, { right, up, back }) => [
    right[0], up[0], back[0], 0,
    right[1], up[1], back[1], 0,
    right[2], up[2], back[2], 0,
    -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
  ];

  // ---- Shaders ----

  const BEND = `
    uniform vec2 uBend;
    vec3 bend(vec3 p) {
      float d = p.z * p.z;
      return vec3(p.x + uBend.x * d, p.y + uBend.y * d, p.z);
    }`;

  const VERTEX = `#version 300 es
    precision highp float;
    layout(location=0) in vec3 aPos;
    layout(location=1) in vec3 aNormal;
    layout(location=2) in vec3 aColor;
    layout(location=3) in vec2 aUv;
    layout(location=4) in float aMat;
    uniform mat4 uModel, uView, uShadow;
    uniform float uTime, uCheer;
    ${BEND}
    out vec3 vObj, vObjN, vWorld, vNormal, vColor, vTrack;
    out vec4 vShadow;
    out vec2 vUv;
    flat out int vMat;
    void main() {
      vec3 p = aPos;
      vMat = int(aMat + 0.5);
      if (vMat == ${MAT.crowd})
        p.y += abs(sin(uTime * (3.0 + aUv.x * 2.0) + aUv.x * 40.0)) * uCheer;
      vec4 w = uModel * vec4(p, 1.0);
      vTrack = w.xyz;
      w.xyz = bend(w.xyz);
      vObj = aPos;
      vObjN = aNormal;
      vWorld = w.xyz;
      vNormal = mat3(uModel) * aNormal;
      vColor = aColor;
      vUv = aUv;
      vShadow = uShadow * w;
      gl_Position = uView * w;
    }`;

  // Shared by the sky and everything that reflects it. Colors are linear.
  const LIGHT = `
    uniform vec3 uSun, uSunColor, uZenith, uHorizon;
    vec3 skyColor(float y) {
      return mix(uHorizon, uZenith, pow(clamp(y * 1.7, 0.0, 1.0), 0.65));
    }
    vec3 film(vec3 c) {
      c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
      return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
    }`;

  const FRAGMENT = `#version 300 es
    precision highp float;
    precision highp sampler2DShadow;
    in vec3 vObj, vObjN, vWorld, vNormal, vColor, vTrack;
    in vec4 vShadow;
    in vec2 vUv;
    flat in int vMat;
    uniform vec3 uCamera, uPaint, uLook;
    uniform float uDistance, uEvening;
    uniform vec2 uLines;
    uniform sampler2D uTexture;
    uniform sampler2DShadow uShadowMap;
    ${LIGHT}
    out vec4 outColor;

    vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }

    float hash(vec2 p) {
      p = fract(p * vec2(0.1031, 0.1030));
      p += dot(p, p.yx + 33.33);
      return fract((p.x + p.y) * p.x);
    }
    // Smooth noise that repeats along the track, like the other patterns.
    float noise(vec2 p, float cells) {
      p *= cells;
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = mod(i.y, ${PATTERN}.0 * cells), b = mod(i.y + 1.0, ${PATTERN}.0 * cells);
      return mix(mix(hash(vec2(i.x, a)), hash(vec2(i.x + 1.0, a)), f.x),
                 mix(hash(vec2(i.x, b)), hash(vec2(i.x + 1.0, b)), f.x), f.y);
    }
    // 1 inside |v| < size, with a soft edge of one pixel.
    float band(float v, float size) {
      float w = fwidth(v) + 1e-4;
      return 1.0 - smoothstep(size - w, size + w, abs(v));
    }
    // Stripes of the given length: 0, 1, 0, 1...
    float stripes(float v, float size) {
      float w = fwidth(v / size) + 1e-4;
      float s = abs(fract(v / size * 0.5) - 0.5) * 2.0;
      return mix(smoothstep(0.5 - w, 0.5 + w, s), 0.5, clamp(w * 1.5 - 0.5, 0.0, 1.0));
    }

    float shadow() {
      vec3 s = vShadow.xyz / vShadow.w * 0.5 + 0.5;
      float edge = max(abs(s.x - 0.5), abs(s.y - 0.5)) * 2.0;
      if (edge > 1.0 || s.z > 1.0) return 1.0;
      float sum = 0.0;
      for (int x = -1; x <= 1; x++)
        for (int y = -1; y <= 1; y++)
          sum += texture(uShadowMap, vec3(s.xy + vec2(x, y) * 1.3 / 2048.0, s.z - 0.0012));
      return mix(sum / 9.0, 1.0, smoothstep(0.85, 1.0, edge));
    }

    vec3 groundColor(out float wet) {
      float x = vTrack.x, s = vTrack.z + uDistance;
      float ax = abs(x);
      wet = 0.0;

      float mow = stripes(s + x * 0.35, 12.0);
      vec3 grass = mix(vec3(0.20, 0.52, 0.13), vec3(0.30, 0.64, 0.17), mow);
      grass *= 0.8 + 0.4 * noise(vec2(x, s), 1.0) * (0.6 + 0.4 * noise(vec2(x, s), 4.0));
      vec3 sand = vec3(0.86, 0.72, 0.48) * (0.88 + 0.2 * noise(vec2(x, s), 3.0));

      float grain = noise(vec2(x, s), 8.0) * 0.5 + noise(vec2(x, s), 2.0) * 0.5;
      vec3 road = vec3(0.27, 0.27, 0.31) * (0.82 + 0.36 * grain);
      // Darker rubber where the cars drive.
      road *= 1.0 - 0.22 * exp(-pow((x - 2.0) * 0.9, 2.0)) - 0.18 * exp(-pow((x + 1.9) * 0.9, 2.0));
      road = mix(road, vec3(0.93), band(ax - 6.75, 0.14));
      road = mix(road, vec3(0.93), band(x + 3.4, 0.09) * stripes(s, 4.0) * 0.8);
      road = mix(road, vec3(0.93), band(x, 0.09) * stripes(s, 4.0) * 0.8);

      // Checkered lines at the start and the finish.
      for (int i = 0; i < 2; i++) {
        float d = vTrack.z - uLines[i];
        float size = i == 0 ? 0.6 : 1.4;
        float check = abs(stripes(x, 0.7) - stripes(d + 0.7, 0.7));
        road = mix(road, mix(vec3(0.04), vec3(0.96), check), band(d, size));
      }
      vec3 curb = mix(vec3(0.95), vec3(0.88, 0.13, 0.12), stripes(s, 2.0));

      vec3 c = mix(sand, grass, smoothstep(10.2, 11.4, ax + noise(vec2(x, s), 1.0)));
      c = mix(c, curb, band(ax, 8.0));
      float onRoad = band(ax, 7.05);
      wet = onRoad;
      return mix(c, road, onRoad);
    }

    void main() {
      vec3 n = normalize(vNormal);
      vec3 on = normalize(vObjN);
      vec3 v = normalize(uCamera - vWorld);
      vec3 c = vColor;
      float shine = 0.0, glow = 0.0, polish = 300.0;

      if (vMat == ${MAT.paint} || vMat == ${MAT.cabin}) {
        c = uPaint;
        shine = 1.0;
        // Decals, projected from the top, the sides and the front.
        vec4 top = texture(uTexture, vec2(0.25 - vObj.x * 0.2, 0.5 - vObj.z * 0.21));
        c = mix(c, top.rgb / max(top.a, 0.01), top.a * smoothstep(0.35, 0.45, on.y));
        if (vMat == ${MAT.paint}) {
          float side = vObj.x > 0.0 ? -1.0 : 1.0;
          vec4 swoosh = texture(uTexture, vec2(0.75 + vObj.z * 0.1, 0.825 - vObj.y * 0.16));
          c = mix(c, swoosh.rgb / max(swoosh.a, 0.01), swoosh.a * smoothstep(0.5, 0.6, abs(on.x)));
          vec4 door = texture(uTexture, vec2(0.75 + side * vObj.z * 0.1, 0.2 - vObj.y * 0.16));
          c = mix(c, door.rgb / max(door.a, 0.01), door.a * smoothstep(0.5, 0.6, abs(on.x)));
          vec4 face = texture(uTexture, vec2(0.75 + vObj.x * 0.2, 0.62 - vObj.y * 0.4));
          c = mix(c, face.rgb / max(face.a, 0.01), face.a * smoothstep(0.3, 0.4, on.z));
          // Wheel arches and the dark underside.
          float arch = min(length(vObj.yz - vec2(0.46, 1.32)), length(vObj.yz - vec2(0.46, -1.32)));
          float dark = step(0.6, abs(vObj.x)) * (1.0 - smoothstep(0.535, 0.55, arch));
          dark = max(dark, 1.0 - smoothstep(0.27, 0.29, vObj.y));
          c = mix(c, vec3(0.03), dark);
          shine *= 1.0 - dark;
        } else {
          float h = vObj.y;
          float glass = smoothstep(0.98, 1.0, h) * (1.0 - smoothstep(1.33, 1.35, h));
          float ax = abs(on.x), az = abs(on.z);
          glass *= smoothstep(0.10, 0.13, abs(ax - az * 0.85));
          if (ax > az * 0.85) glass *= smoothstep(0.045, 0.06, abs(vObj.z + 0.42));
          c = mix(c, vec3(0.05, 0.09, 0.14), glass);
          shine += glass * 0.8;
        }
      } else if (vMat == ${MAT.gloss}) {
        shine = 0.7;
      } else if (vMat == ${MAT.lid}) {
        c = uPaint * 0.92;
        shine = 1.0;
      } else if (vMat == ${MAT.textured}) {
        c = texture(uTexture, vUv).rgb;
        glow = 0.05 + uEvening * 0.5;
      } else if (vMat == ${MAT.eye}) {
        float a = dot(on, uLook);
        float w = fwidth(a) + 1e-4;
        c = vec3(1.0);
        float ring = length(on - uLook) ;
        vec3 iris = mix(vec3(0.35, 0.20, 0.05), vec3(0.95, 0.62, 0.12), smoothstep(0.25, 0.6, ring));
        c = mix(c, vec3(0.12, 0.07, 0.03), smoothstep(0.79 - w, 0.79 + w, a));
        c = mix(c, iris, smoothstep(0.82 - w, 0.82 + w, a));
        c = mix(c, vec3(0.01), smoothstep(0.93 - w, 0.93 + w, a));
        float spark = dot(on, normalize(uLook + vec3(0.24, 0.3, 0.0)));
        c = mix(c, vec3(1.6), smoothstep(0.984, 0.989, spark));
        glow = 0.35;
        shine = 0.5;
        polish = 700.0;
      } else if (vMat == ${MAT.light}) {
        glow = 0.6 + uEvening * 3.0;
      } else if (vMat == ${MAT.ground}) {
        float road;
        c = groundColor(road);
      } else if (vMat == ${MAT.wheel}) {
        float r = length(vObj.yz);
        c = vec3(0.045);
        if (abs(on.x) > 0.25 && r < 0.42) {
          float w = fwidth(r) + 1e-4;
          float spoke = cos(atan(vObj.y, vObj.z) * 5.0);
          vec3 rim = mix(vec3(0.05), vec3(0.88, 0.9, 0.94), max(smoothstep(-0.1, 0.1, spoke), smoothstep(0.24, 0.25, r)));
          rim = mix(vec3(1.0, 0.76, 0.1), rim, smoothstep(0.085, 0.095, r));
          c = mix(rim, c, smoothstep(0.29 - w, 0.29 + w, r));
          c = mix(c, vec3(0.95), band(r - 0.365, 0.013));
          shine = 0.5 * (1.0 - smoothstep(0.28, 0.3, r));
        }
      }

      c = lin(c);
      float light = dot(n, uSun);
      float sun = smoothstep(-0.05, 1.0, light) * 1.05;
      if (light > -0.05) sun *= shadow();
      vec3 ambient = mix(vec3(0.20, 0.24, 0.16), skyColor(0.5) * 0.75 + 0.18, n.y * 0.5 + 0.5);
      vec3 col = c * (uSunColor * sun + ambient) + c * glow;

      if (shine > 0.0) {
        vec3 r = reflect(-v, n);
        float fresnel = 0.05 + 0.75 * pow(1.0 - max(dot(n, v), 0.0), 4.0);
        vec3 env = mix(vec3(0.05, 0.06, 0.05), skyColor(r.y), smoothstep(-0.06, 0.06, r.y));
        env += smoothstep(0.55, 0.62, r.y) * (1.0 - smoothstep(0.80, 0.9, r.y)) * 0.8;
        col = mix(col, env, fresnel * min(shine, 1.0));
        col += env * 0.10 * max(shine - 1.0, 0.0);
        col += uSunColor * pow(max(dot(r, uSun), 0.0), polish) * 2.5 * shine * step(0.02, sun);
        col += uSunColor * pow(max(dot(r, uSun), 0.0), 24.0) * 0.12 * shine * sun;
      } else {
        // Soft light around the edges, like in cartoons.
        col += c * uSunColor * pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.25 * float(vMat != ${MAT.ground});
      }

      float far = length(uCamera - vWorld) * 0.004;
      col = mix(col, uHorizon * 0.92, 1.0 - exp(-far * far));
      outColor = vec4(film(col), 1.0);
    }`;

  const SHADOW_VERTEX = `#version 300 es
    precision highp float;
    layout(location=0) in vec3 aPos;
    uniform mat4 uModel, uShadow;
    ${BEND}
    void main() {
      gl_Position = uShadow * vec4(bend((uModel * vec4(aPos, 1.0)).xyz), 1.0);
    }`;
  const SHADOW_FRAGMENT = `#version 300 es
    precision mediump float;
    void main() {}`;

  const SKY_VERTEX = `#version 300 es
    precision highp float;
    uniform vec3 uRight, uUp, uBack;
    uniform vec4 uLens;
    out vec3 vRay;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
      vRay = uRight * (p.x - uLens.z) * uLens.x + uUp * (p.y - uLens.w) * uLens.y - uBack;
      gl_Position = vec4(p, 0.9999, 1.0);
    }`;
  const SKY_FRAGMENT = `#version 300 es
    precision highp float;
    in vec3 vRay;
    uniform float uTime, uHeading, uEvening;
    ${LIGHT}
    out vec4 outColor;
    float hash(vec2 p) {
      p = fract(p * vec2(0.1031, 0.1030));
      p += dot(p, p.yx + 33.33);
      return fract((p.x + p.y) * p.x);
    }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
                 mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }
    float clouds(vec2 p) {
      return noise(p) * 0.5 + noise(p * 2.1 + 7.0) * 0.27 + noise(p * 4.3) * 0.15 + noise(p * 8.7) * 0.08;
    }
    void main() {
      vec3 r = normalize(vRay);
      vec3 col = skyColor(r.y);
      float sun = max(dot(r, uSun), 0.0);

      if (r.y > 0.02) {
        vec2 p = r.xz / (r.y + 0.18) * 1.5 + vec2(uTime * 0.012 + uHeading * 0.6, 3.0);
        float c = smoothstep(0.52, 0.78, clouds(p)) * smoothstep(0.03, 0.2, r.y);
        float lit = clamp(0.75 + (clouds(p) - clouds(p + uSun.xz * 0.25)) * 2.2, 0.35, 1.2);
        col = mix(col, (uSunColor * 0.32 + uHorizon * 0.35) * lit, c * 0.8);
        vec2 g = vec2(atan(r.x, r.z), r.y) * 60.0;
        float star = step(0.985, hash(floor(g))) * (1.0 - smoothstep(0.03, 0.09, length(fract(g) - 0.5)));
        col += star * smoothstep(0.75, 1.0, uEvening) * smoothstep(0.15, 0.5, r.y) * (1.0 - c) * 0.7;
      }
      col += uSunColor * (pow(sun, 6.0) * 0.07 + pow(sun, 60.0) * 0.22 + smoothstep(0.9982, 0.9988, sun) * 3.0);

      // Two rows of hills.
      float a = atan(r.x, r.z) + uHeading;
      float far = 0.085 + 0.035 * sin(a * 5.0 + 1.0) + 0.022 * sin(a * 11.0) + 0.01 * sin(a * 23.0 + 2.0);
      float near = 0.035 + 0.018 * sin(a * 7.0 + 4.0) + 0.012 * sin(a * 17.0) + 0.003 * sin(a * 61.0);
      float w = fwidth(r.y) + 1e-4;
      vec3 blue = mix(vec3(0.10, 0.20, 0.36) * (0.4 + uSunColor * 0.3), uHorizon, 0.45 - r.y * 1.5);
      vec3 green = mix(vec3(0.07, 0.22, 0.09) * (0.3 + uSunColor * 0.4), uHorizon, 0.42 - r.y * 3.0);
      col = mix(blue, col, smoothstep(far - w, far + w, r.y));
      col = mix(green, col, smoothstep(near - w, near + w, r.y));
      col = mix(uHorizon * 0.92, col, smoothstep(-0.02, 0.025, r.y));
      outColor = vec4(film(col), 1.0);
    }`;

  // Smoke and confetti.
  const DUST_VERTEX = `#version 300 es
    precision highp float;
    layout(location=0) in vec4 aPos;
    layout(location=1) in vec4 aColor;
    uniform mat4 uView;
    uniform float uPixels;
    ${BEND}
    out vec4 vColor;
    void main() {
      vColor = aColor;
      gl_Position = uView * vec4(bend(aPos.xyz), 1.0);
      gl_PointSize = min(abs(aPos.w) * uPixels / gl_Position.w, 400.0);
      if (aPos.w < 0.0) vColor.a = -1.0;
    }`;
  const DUST_FRAGMENT = `#version 300 es
    precision highp float;
    in vec4 vColor;
    out vec4 outColor;
    void main() {
      float r = length(gl_PointCoord - 0.5) * 2.0;
      float a = vColor.a < 0.0 ? 1.0 : vColor.a * (1.0 - smoothstep(0.2, 1.0, r));
      outColor = vec4(vColor.rgb * a, a);
    }`;

  // ---- Shapes ----

  const power = (v, e) => Math.sign(v) * Math.abs(v) ** e;

  class Mesh {
    constructor() {
      this.data = [];
      this.index = [];
      this.count = 0;
    }

    vertex(p, n, color, mat, u = 0, v = 0) {
      this.data.push(...p, ...n, ...color, u, v, mat);
      return this.count++;
    }

    // Connect a grid of (cols + 1) x (rows + 1) vertices added row by row.
    grid(first, cols, rows) {
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const a = first + r * (cols + 1) + c;
          const b = a + cols + 1;
          this.index.push(a, b, a + 1, a + 1, b, b + 1);
        }
    }

    // Anything between a ball (n = 2) and a box with round edges (n = 8).
    // Low `detail` is fine for things far away. `taper` narrows the top.
    blob([x, y, z], [rx, ry, rz], color, mat = MAT.matte, { n = 2, detail = 12, taper = 0, part = 1, phase = 0 } = {}) {
      const first = this.count;
      const e = 2 / n;
      const rows = Math.max(3, Math.round(detail * 0.6 * part));
      for (let i = 0; i <= rows; i++) {
        const v = Math.PI / 2 - (i / rows) * Math.PI * part;
        for (let j = 0; j <= detail; j++) {
          const u = (j / detail) * Math.PI * 2;
          const px = power(Math.cos(v), e) * power(Math.cos(u), e);
          const py = power(Math.sin(v), e);
          const pz = power(Math.cos(v), e) * power(Math.sin(u), e);
          const thin = 1 - taper * (py * 0.5 + 0.5);
          this.vertex(
            [x + px * rx * thin, y + py * ry, z + pz * rz * thin],
            normalize([power(px, n - 1) / rx, power(py, n - 1) / ry + taper * 0.4, power(pz, n - 1) / rz]),
            color, mat, phase, 0,
          );
        }
      }
      this.grid(first, detail, rows);
    }

    box(at, size, color, mat = MAT.matte, phase = 0) {
      const [hx, hy, hz] = size.map((s) => s / 2);
      const [x, y, z] = at;
      const sides = [
        [[1, 0, 0], [0, 0, -hz], [0, hy, 0], hx], [[-1, 0, 0], [0, 0, hz], [0, hy, 0], hx],
        [[0, 1, 0], [hx, 0, 0], [0, 0, -hz], hy], [[0, -1, 0], [hx, 0, 0], [0, 0, hz], hy],
        [[0, 0, 1], [hx, 0, 0], [0, hy, 0], hz], [[0, 0, -1], [-hx, 0, 0], [0, hy, 0], hz],
      ];
      for (const [n, r, u, d] of sides) {
        const first = this.count;
        for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
          this.vertex([0, 1, 2].map((i) => [x, y, z][i] + n[i] * d + r[i] * a + u[i] * b), n, color, mat, phase, 0);
        this.grid(first, 1, 1);
      }
    }

    // A flat sign. `right` and `up` are half its width and height.
    sign(at, right, up, [u0, v0, u1, v1]) {
      const n = normalize(cross(right, up));
      const first = this.count;
      for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
        this.vertex(
          at.map((c, i) => c + right[i] * a + up[i] * b), n, [1, 1, 1], MAT.textured,
          a < 0 ? u0 : u1, b < 0 ? v1 : v0,
        );
      this.grid(first, 1, 1);
    }

    // Upright cone or pole.
    cone([x, y, z], r0, r1, h, color, mat = MAT.matte, detail = 10) {
      const first = this.count;
      for (const [r, dy] of [[r0, 0], [r1, h]])
        for (let j = 0; j <= detail; j++) {
          const a = (j / detail) * Math.PI * 2;
          this.vertex([x + Math.cos(a) * r, y + dy, z + Math.sin(a) * r],
            normalize([Math.cos(a), (r0 - r1) / h, Math.sin(a)]), color, mat);
        }
      this.grid(first, detail, 1);
    }

    // Turn a profile of [x, radius] points around the x axis.
    turned(profile, color, mat, detail = 28) {
      const first = this.count;
      profile.forEach(([x, r], i) => {
        const a = profile[Math.max(0, i - 1)], b = profile[Math.min(profile.length - 1, i + 1)];
        const [nx, nr] = normalize([-(b[1] - a[1]), b[0] - a[0]]);
        for (let j = 0; j <= detail; j++) {
          const u = (j / detail) * Math.PI * 2;
          this.vertex([x, Math.cos(u) * r, Math.sin(u) * r], [nx, Math.cos(u) * nr, Math.sin(u) * nr], color, mat);
        }
      });
      this.grid(first, detail, profile.length - 1);
    }

    // The car's main body: a rounded shape that follows curves along z.
    body(cols = 40, rows = 44) {
      const first = this.count;
      const at = (i, j) => {
        const t = Math.sin(((i / rows) * 2 - 1) * (Math.PI / 2));
        const z = t * 2.2;
        const round = (1 - Math.abs(t) ** 7) ** (1 / 3.2);
        const width = 0.95 - 0.07 * Math.exp(-((z * 1.5) ** 2));
        const top = 0.98 - 0.1 * smooth(0.3, 2.0, z) + 0.05 * smooth(-0.6, -1.8, z);
        const middle = 0.58, bottom = 0.22;
        const a = (j / cols) * Math.PI * 2;
        const s = power(Math.sin(a), 2 / 3.4);
        return [
          power(Math.cos(a), 2 / 3.4) * width * round,
          middle + s * (s > 0 ? top - middle : middle - bottom) * round,
          z,
        ];
      };
      const minus = (a, b) => a.map((v, i) => v - b[i]);
      for (let i = 0; i <= rows; i++)
        for (let j = 0; j <= cols; j++) {
          const along = minus(at(Math.min(rows, i + 1), j), at(Math.max(0, i - 1), j));
          const around = minus(at(i, j + 0.5), at(i, j - 0.5));
          let n = normalize(cross(around, along));
          if (i === 0) n = [0, 0, -1];
          if (i === rows) n = [0, 0, 1];
          this.vertex(at(i, j), n, [1, 1, 1], MAT.paint);
        }
      this.grid(first, cols, rows);
    }
  }

  function carMesh() {
    const m = new Mesh();
    const white = [1, 1, 1], dark = [0.06, 0.06, 0.08], chrome = [0.8, 0.83, 0.88];
    m.body();
    m.blob([0, 0.93, -0.42], [0.76, 0.6, 1.08], white, MAT.cabin, { n: 2.7, detail: 40, taper: 0.16 });
    for (const x of [-1, 1]) {
      for (const z of [1.32, -1.32])
        m.blob([x * 0.72, 0.6, z], [0.33, 0.52, 0.78], white, MAT.paint, { n: 2.3, detail: 32 });
      m.blob([x * 0.9, 0.3, 0], [0.12, 0.09, 0.72], dark, MAT.gloss, { n: 4 }); // side skirt
      m.blob([x * 0.6, 0.76, -2.13], [0.2, 0.1, 0.08], [1, 0.08, 0.05], MAT.light, { n: 3 }); // tail light
      m.blob([x * 0.32, 0.32, -2.2], [0.08, 0.08, 0.16], chrome, MAT.gloss, { n: 2.5 }); // exhaust
      m.blob([x * 0.55, 1.25, -1.86], [0.05, 0.27, 0.13], dark, MAT.gloss, { n: 5 }); // wing post
      m.blob([x * 0.98, 1.54, -1.95], [0.05, 0.17, 0.32], white, MAT.lid, { n: 5 }); // wing end
      m.blob([x * 0.88, 1.1, 0.42], [0.13, 0.09, 0.09], white, MAT.lid); // mirror
    }
    m.blob([0, 1.52, -1.95], [0.98, 0.05, 0.28], white, MAT.lid, { n: 5, detail: 20 }); // wing
    m.blob([0, 0.24, 2.04], [0.8, 0.05, 0.24], dark, MAT.gloss, { n: 4, detail: 20 }); // front lip
    m.blob([0, 0.42, -2.12], [0.75, 0.14, 0.12], dark, MAT.gloss, { n: 4 }); // rear bumper
    m.cone([0.3, 1.45, -0.9], 0.015, 0.01, 0.5, dark); // antenna
    m.blob([0.3, 1.98, -0.9], [0.075, 0.075, 0.075], [1, 0.8, 0.1], MAT.gloss);
    return m;
  }

  function wheelMesh() {
    const m = new Mesh();
    const half = [[0.17, 0.001], [0.17, 0.09], [0.14, 0.2], [0.14, 0.27], [0.18, 0.3], [0.19, 0.38], [0.16, 0.44], [0.1, 0.46]];
    const profile = [...half.map(([x, r]) => [-x, r]), ...half.reverse()];
    m.turned(profile, [0, 0, 0], MAT.wheel, 32);
    return m;
  }

  function ball(mat, options) {
    const m = new Mesh();
    m.blob([0, 0, 0], [1, 1, 1], [1, 1, 1], mat, { detail: 28, ...options });
    return m;
  }

  function groundMesh() {
    const m = new Mesh();
    const xs = [-420, -120, -40, -14, 0, 14, 40, 120, 420];
    const rows = 80;
    for (let i = 0; i <= rows; i++)
      for (const x of xs) m.vertex([x, 0, -200 + i * 8], [0, 1, 0], [1, 1, 1], MAT.ground);
    m.grid(0, xs.length - 1, rows);
    return m;
  }

  // Where each sign is in the sign texture: left, top, right, bottom.
  const SIGNS = {
    start: [0, 0, 1, 0.25],
    finish: [0, 0.25, 1, 0.5],
    ziggy: [0, 0.5, 0.5, 1],
    tadaa: [0.5, 0.5, 1, 1],
  };

  const CROWD = ["#ff5c5c", "#ffd43b", "#4dabf7", "#51cf66", "#ff922b", "#f783ac", "#ffffff", "#9775fa"].map(srgb);
  const SKIN = ["#ffdbb5", "#e8b48a", "#b97a4f", "#7d4b2e"].map(srgb);

  function addTree(m, x, z, size) {
    const green = mix3([0.13, 0.42, 0.14], [0.32, 0.6, 0.16], Math.random());
    m.cone([x, 0, z], 0.35 * size, 0.22 * size, 1.8 * size, [0.4, 0.26, 0.15], MAT.matte, 7);
    if (Math.random() < 0.5) {
      for (let i = 0; i < 3; i++)
        m.cone([x, (1.2 + i * 1.5) * size, z], (2 - i * 0.5) * size, 0.05, 2.4 * size,
          green.map((c) => c * (0.75 + i * 0.15)), MAT.matte, 9);
    } else {
      m.blob([x, 3.4 * size, z], [2 * size, 1.9 * size, 2 * size], green, MAT.matte, { detail: 10 });
      m.blob([x + 1.1 * size, 2.7 * size, z + 0.6 * size], [1.3 * size, 1.2 * size, 1.3 * size],
        green.map((c) => c * 0.88), MAT.matte, { detail: 8 });
    }
  }

  // side: -1 or 1. Rows of people behind a colorful wall.
  function addStand(m, side, z, length) {
    const rows = 5;
    for (let r = 0; r < rows; r++) {
      const x = side * (17 + r * 1.5), y = 1 + r * 0.95;
      m.box([x, y / 2, z], [1.5, y, length], r % 2 ? [0.72, 0.75, 0.82] : [0.62, 0.65, 0.74]);
      for (let k = 0; k < length / 1.05; k++) {
        if (Math.random() < 0.12) continue;
        const pz = z - length / 2 + 0.6 + k * 1.05 + rnd(-0.15, 0.15), phase = Math.random();
        m.box([x, y + 0.42, pz], [0.5, 0.85, 0.62], CROWD[Math.floor(rnd(0, 8))], MAT.crowd, phase);
        m.blob([x, y + 1.1, pz], [0.29, 0.31, 0.29], SKIN[Math.floor(rnd(0, 4))], MAT.crowd, { detail: 6, phase });
      }
    }
    m.box([side * 16.1, 0.8, z], [0.2, 1.6, length], [0.95, 0.35, 0.2]);
    m.box([side * 21, 9.2, z], [11, 0.25, length + 1], [0.95, 0.95, 0.98]);
    for (const end of [-1, 0, 1])
      m.cone([side * 25.4, 0, z + (end * length) / 2.1], 0.2, 0.2, 9.2, [0.5, 0.52, 0.6]);
  }

  function addSign(m, side, z, sign) {
    // Turned a little towards the road, readable from both sides.
    const r = [-3.7, 0, -side * 2.4];
    m.sign([side * 18, 4.6, z], r, [0, 2.2, 0], SIGNS[sign]);
    m.sign([side * 18, 4.6, z + 0.05], r.map((c) => -c), [0, 2.2, 0], SIGNS[sign]);
    for (const e of [-0.7, 0.7])
      m.cone([side * 18 + r[0] * e, 0, z + r[2] * e], 0.14, 0.14, 2.6, [0.35, 0.37, 0.45]);
  }

  // One piece of scenery, from z = 0 to CHUNK. `kind` decides what is on it.
  function sceneryMesh(kind) {
    const m = new Mesh();
    for (const side of [-1, 1]) {
      for (const y of [0.5, 0.95]) m.box([side * 12.5, y, CHUNK / 2], [0.1, 0.26, CHUNK], [0.88, 0.9, 0.94], MAT.gloss);
      for (let z = 3; z < CHUNK; z += 6) m.box([side * 12.65, 0.5, z], [0.14, 1.1, 0.2], [0.5, 0.52, 0.58]);
    }
    if (kind === "plain") return m;

    const free = (side, z) =>
      !(kind === "stand" && side < 0 && z > 10 && z < 54) && !(kind === "signs" && Math.abs(z - 30) < 9);
    for (const side of [-1, 1])
      for (let i = 0; i < (kind === "forest" ? 17 : 10); i++) {
        const z = rnd(2, CHUNK - 2);
        const x = side * (free(side, z) ? rnd(18, 62) : rnd(34, 62));
        addTree(m, x, z, rnd(0.8, 1.5));
      }
    const pole = kind === "forest" ? 1 : -1;
    m.cone([pole * 14.2, 0, 2], 0.18, 0.11, 10.5, [0.55, 0.58, 0.66]);
    m.box([pole * 13.3, 10.5, 2], [2.4, 0.5, 0.35], [0.4, 0.42, 0.5]);
    for (const o of [-0.75, 0, 0.75]) m.blob([pole * 13.3 + o, 10.35, 1.8], [0.3, 0.24, 0.16], [1, 0.95, 0.75], MAT.light, { detail: 8 });

    if (kind === "stand") addStand(m, -1, 32, 36);
    if (kind === "signs") {
      addSign(m, 1, 30, "ziggy");
      addSign(m, -1, 30, "tadaa");
    }
    if (kind === "balloon") {
      const [x, y, z] = [-48, 27, 30];
      const stripes = ["#ff5c5c", "#ffd43b", "#ffffff"].map(srgb);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        m.blob([x + Math.cos(a) * 2.6, y, z + Math.sin(a) * 2.6], [3.4, 6.5, 3.4], stripes[i % 3], MAT.matte, { detail: 12 });
      }
      m.box([x, y - 9, z], [1.8, 1.5, 1.8], [0.6, 0.4, 0.22]);
      for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) m.cone([x + a * 0.8, y - 8.4, z + b * 0.8], 0.05, 0.05, 4, [0.9, 0.9, 0.9], MAT.matte, 4);
    }
    // Tire stacks behind the rail.
    if (kind !== "forest")
      for (let i = 0; i < 9; i++)
        for (let k = 0; k < 2; k++)
          m.blob([14, 0.3 + k * 0.55, 6 + i * 1.3], [0.6, 0.28, 0.6], i % 2 ? [0.92, 0.92, 0.92] : [0.85, 0.15, 0.13], MAT.matte, { n: 4, detail: 10 });
    return m;
  }

  // The arch over the start or finish line, optionally with grandstands.
  function gateMesh(sign, color, stands) {
    const m = new Mesh();
    for (const side of [-1, 1]) {
      m.blob([side * 13.4, 4.5, 0], [0.7, 4.6, 0.7], color, MAT.gloss, { n: 6, detail: 16 });
      for (let i = 0; i < 4; i++) m.box([side * 13.4, 1.4 + i * 2.1, 0], [1.46, 0.5, 1.46], [0.97, 0.97, 1]);
      m.blob([side * 13.4, 9.6, 0], [0.55, 0.55, 0.55], [1, 0.85, 0.4], MAT.light);
      if (stands) addStand(m, side, 6, 44);
    }
    m.box([0, 7.7, 0], [27, 3.3, 0.8], color);
    if (sign) {
      m.sign([0, 7.7, -0.42], [-13.2, 0, 0], [0, 1.5, 0], SIGNS[sign]);
      m.sign([0, 7.7, 0.42], [13.2, 0, 0], [0, 1.5, 0], SIGNS[sign]);
    }
    return m;
  }

  // ---- Textures, drawn on a 2D canvas ----

  function painter(width, height) {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c.getContext("2d");
  }

  const FONT = '900 italic 100px "Arial Black", Arial, Helvetica, sans-serif';

  function text(g, value, x, y, size, fill, line, lineWidth) {
    g.save();
    g.translate(x, y);
    g.scale(size / 100, size / 100);
    g.font = FONT;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    if (line) {
      g.strokeStyle = line;
      g.lineWidth = lineWidth;
      g.strokeText(value, 0, 0);
    }
    g.fillStyle = fill;
    g.fillText(value, 0, 0);
    g.restore();
  }

  // Decals of one car: top view on the left half, then the side and the front.
  // The factors match the decal lines in the fragment shader.
  function carTexture(number, trim) {
    const g = painter(1024, 1024);
    // Racing stripes over the hood, roof and tail.
    g.fillStyle = trim;
    for (const x of [-0.2, 0.2]) g.fillRect(256 - x * 205 - 24, 0, 48, 1024);

    // Side: the number on the door. The swoosh is separate, at the bottom,
    // because it is mirrored on the other side of the car and a number is not.
    const side = (z, y) => [768 + z * 102, 845 - y * 164];
    g.fillStyle = trim;
    g.beginPath();
    g.moveTo(...side(-2.2, 0.86));
    g.quadraticCurveTo(...side(0, 0.78), ...side(0.75, 0.66));
    g.quadraticCurveTo(...side(0, 0.52), ...side(-2.2, 0.5));
    g.fill();
    g.fillStyle = "#fff";
    g.beginPath();
    g.ellipse(768, 103, 34, 46, 0, 0, Math.PI * 2);
    g.fill();
    text(g, number, 766, 107, number.length > 1 ? 44 : 64, "#1b1f3b");

    // Front: a big open grin.
    const face = (x, y) => [768 + x * 205, 635 - y * 410];
    const grin = new Path2D();
    grin.moveTo(...face(-0.62, 0.72));
    grin.quadraticCurveTo(...face(0, 0.58), ...face(0.62, 0.72));
    grin.bezierCurveTo(...face(0.55, 0.3), ...face(0.22, 0.3), ...face(0, 0.3));
    grin.bezierCurveTo(...face(-0.22, 0.3), ...face(-0.55, 0.3), ...face(-0.62, 0.72));
    g.fillStyle = "#4a0d18";
    g.fill(grin);
    g.save();
    g.clip(grin);
    g.fillStyle = "#ff7a85";
    g.beginPath();
    g.ellipse(...face(0, 0.29), 64, 36, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fff";
    g.beginPath();
    g.moveTo(...face(-0.7, 0.78));
    g.lineTo(...face(0.7, 0.78));
    g.lineTo(...face(0.7, 0.6));
    g.quadraticCurveTo(...face(0, 0.44), ...face(-0.7, 0.6));
    g.fill();
    g.restore();
    g.strokeStyle = "#1d1020";
    g.lineWidth = 7;
    g.lineJoin = "round";
    g.stroke(grin);
    return g.canvas;
  }

  function signTexture() {
    const g = painter(1024, 512);
    // START
    g.fillStyle = "#12a046";
    g.fillRect(0, 0, 1024, 128);
    text(g, "START", 512, 70, 104, "#fff", "#0a4d24", 16);
    // FINISH between checkers
    g.fillStyle = "#fff";
    g.fillRect(0, 128, 1024, 128);
    g.fillStyle = "#15151c";
    for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) if ((x + y) % 2) g.fillRect(x * 32, 128 + y * 32, 32, 32);
    g.fillStyle = "#dd1a26";
    g.fillRect(224, 128, 576, 128);
    text(g, "FINISH", 512, 198, 104, "#fff", "#6d0a11", 16);
    // Billboards
    g.fillStyle = "#ffd43b";
    g.fillRect(0, 256, 512, 256);
    g.fillStyle = "#ffb703";
    for (let i = 0; i < 12; i++) {
      g.beginPath();
      g.moveTo(256, 384);
      g.arc(256, 384, 400, (i * Math.PI) / 6, ((i + 0.5) * Math.PI) / 6);
      g.save();
      g.beginPath();
      g.rect(0, 256, 512, 256);
      g.clip();
      g.beginPath();
      g.moveTo(256, 384);
      g.arc(256, 384, 400, (i * Math.PI) / 6, ((i + 0.5) * Math.PI) / 6);
      g.fill();
      g.restore();
    }
    text(g, "GO", 256, 322, 90, "#fff", "#dd1a26", 22);
    text(g, "ZIGGY!", 256, 432, 118, "#fff", "#dd1a26", 22);
    g.fillStyle = "#4c3fd1";
    g.fillRect(512, 256, 512, 256);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = ["#ff5c8a", "#ffd43b", "#51cf66", "#4dabf7"][i % 4];
      g.fillRect(520 + hash(i) * 490, 262 + hash(i + 50) * 236, 14, 14);
    }
    text(g, "TADAA!", 768, 390, 112, "#ffd43b", "#1d1658", 22);
    return g.canvas;
  }

  // ---- WebGL setup ----

  let gl = null; // null until first shown, or while the browser took it away
  let failed = false;
  let world = null; // programs, meshes and textures

  function program(vertex, fragment) {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join("\n");
      throw new Error(`Race shader: ${gl.getProgramInfoLog(p)}\n${log}`);
    }
    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(p, i);
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: uniforms };
  }

  function upload(mesh) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.data), gl.STATIC_DRAW);
    [3, 3, 3, 2, 1].reduce((offset, size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, 48, offset);
      return offset + size * 4;
    }, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(mesh.index), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: mesh.index.length };
  }

  function texture(source) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  }

  const SHADOW_SIZE = 2048;
  const MAX_DUST = 420;

  function build() {
    gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available");

    const shadowMap = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, shadowMap);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const shadowBuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowBuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowMap, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const dustVao = gl.createVertexArray();
    const dustBuffer = gl.createBuffer();
    gl.bindVertexArray(dustVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_DUST * 32, gl.DYNAMIC_DRAW);
    for (const i of [0, 1]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16);
    }
    gl.bindVertexArray(null);

    world = {
      main: program(VERTEX, FRAGMENT),
      shadow: program(SHADOW_VERTEX, SHADOW_FRAGMENT),
      sky: program(SKY_VERTEX, SKY_FRAGMENT),
      dust: program(DUST_VERTEX, DUST_FRAGMENT),
      empty: gl.createVertexArray(),
      shadowMap, shadowBuffer, dustVao, dustBuffer,
      car: upload(carMesh()),
      wheel: upload(wheelMesh()),
      eye: upload(ball(MAT.eye)),
      lid: upload(ball(MAT.lid, { part: 0.5 })),
      ground: upload(groundMesh()),
      plain: upload(sceneryMesh("plain")),
      scenery: ["forest", "stand", "signs", "forest", "balloon"].map((kind) => upload(sceneryMesh(kind))),
      start: upload(gateMesh("start", srgb("#12a046"), true)),
      finish: upload(gateMesh("finish", srgb("#dd1a26"), true)),
      checkpoint: upload(gateMesh(null, srgb("#ffb703"), false)),
      signs: texture(signTexture()),
      hero: texture(carTexture("7", "#ffffff")),
      rivals: RIVALS.map((r) => texture(carTexture(r.number, r.trim))),
    };
  }

  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    world = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    if (!canvas.hidden) build();
  });

  // ---- The race ----

  let camera = null; // { yaw, distance, height }, glides to where it should be
  let heading = 0; // turns the hills in curves
  let lastDistance = 0;
  let dust = [];
  let confetti = false;
  let quality = 1; // lowered when the device can't keep up
  let slowFrames = 0;
  let blinkAt = 2;

  const distanceAt = (e) => SPEED * (e - SPEED_UP * (1 - Math.exp(-e / SPEED_UP)));
  const speedAt = (e) => SPEED * (1 - Math.exp(-e / SPEED_UP));

  function restart() {
    camera = null;
    heading = 0;
    lastDistance = 0;
    dust = [];
    confetti = false;
  }

  function puff(x, y, s, size, vx, vy, vs, life, color, square) {
    if (dust.length >= MAX_DUST) dust.shift();
    dust.push({ x, y, s, size, vx, vy, vs, age: 0, life, color, square });
  }

  // Sky and light from day (0) through golden light to evening (1).
  const DAY = [
    { zenith: "#1565d8", horizon: "#8cc4f5", sun: [2.7, 2.55, 2.3], height: 0.85 },
    { zenith: "#2a62c4", horizon: "#f5b878", sun: [2.8, 2.1, 1.35], height: 0.5 },
    { zenith: "#231f63", horizon: "#ee6f55", sun: [2.0, 1.05, 0.65], height: 0.24 },
  ].map((d) => ({ ...d, zenith: linear(d.zenith), horizon: linear(d.horizon) }));

  function daylight(p) {
    const i = p < 0.55 ? 0 : 1;
    const f = i ? (p - 0.55) / 0.45 : p / 0.55;
    const a = DAY[i], b = DAY[i + 1];
    return {
      zenith: mix3(a.zenith, b.zenith, f),
      horizon: mix3(a.horizon, b.horizon, f),
      color: mix3(a.sun, b.sun, f),
      direction: normalize([0.55, mix(a.height, b.height, f), 0.75]),
    };
  }

  // Where the camera should be. yaw 0 is behind the car, PI in front of it.
  // It stays on the hero's side of the track so rivals never block the view.
  const SHOTS = [
    { yaw: 0.35, distance: 8.6, height: 2.6 },
    { yaw: 2.55, distance: 7.6, height: 1.7 },
    { yaw: 0.8, distance: 8.2, height: 1.8 },
    { yaw: 2.85, distance: 8.4, height: 2.9 },
    { yaw: 2.2, distance: 7.4, height: 1.2 },
  ];

  function shotFor(state, time) {
    if (!state.running) return { yaw: 2.6 + Math.sin(time * 0.25) * 0.2, distance: 7.4, height: 1.6, ease: 2 };
    const { elapsed: e, seconds } = state;
    if (e > seconds) return { yaw: 2.65 + Math.sin(time * 0.3) * 0.15, distance: 8, height: 1.7, ease: 1.7 };
    // The last part is seen from behind, with the finish line ahead.
    if (seconds - e < Math.min(7, seconds * 0.45)) return { yaw: 0.2, distance: 8.8, height: 2.5, ease: 1.5 };
    if (e < 1) return { yaw: 2.6, distance: 7.4, height: 1.6, ease: 2 };
    return { ...SHOTS[Math.floor((e - 1) / 7) % SHOTS.length], ease: 1.1 };
  }

  function carState(state, time) {
    const { elapsed: e, seconds, running } = state;
    const after = running ? Math.max(0, e - seconds) : 0;
    const driving = running ? Math.min(e, seconds) : 0;
    const finish = distanceAt(seconds);
    const endSpeed = speedAt(seconds);
    const brake = 1 - Math.exp(-after / SLOW_DOWN);
    return {
      after,
      finish,
      distance: running ? distanceAt(driving) + endSpeed * SLOW_DOWN * brake : 0,
      speed: running ? (after ? endSpeed * (1 - brake) : speedAt(driving)) : 0,
      // Two full spins after the finish.
      spin: smooth(0.15, 2.3, after) * Math.PI * 4,
      x: 2.2 + Math.sin(driving * 0.55) * 0.9 * smooth(0, 3, driving) * smooth(0, 2, seconds - driving),
      time,
    };
  }

  function draw(time, dt, progress, state) {
    if (!world || gl.isContextLost()) return;

    // Fewer pixels when it runs below about 40 frames per second.
    if (dt > 0.026 && dt < 0.09) slowFrames++;
    else slowFrames = Math.max(0, slowFrames - 1);
    if (slowFrames > 45 && quality > 0.5) {
      quality *= 0.8;
      slowFrames = 0;
    }
    const ratio = Math.min(window.devicePixelRatio || 1, 2) * quality;
    const width = Math.max(1, Math.round((canvas.clientWidth || innerWidth) * ratio));
    const height = Math.max(1, Math.round((canvas.clientHeight || innerHeight) * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const aspect = width / height;

    const car = carState(state, time);
    const S = car.distance;
    if (S < lastDistance) restart();
    const moved = S - lastDistance;
    lastDistance = S;

    // Curves and hills, but straight and flat near the start and finish.
    const calm = smooth(10, 110, S) * smooth(20, 170, car.finish - S);
    const bendX = (0.0011 * Math.sin(S * 0.0062) + 0.0006 * Math.sin(S * 0.0141 + 1)) * calm;
    const bendY = (0.00022 * Math.sin(S * 0.0081) - 0.0001) * calm - 0.00006;
    heading += bendX * 2 * moved;

    // Camera
    const target = shotFor(state, time);
    if (!camera) camera = { ...target };
    const ease = 1 - Math.exp(-dt * target.ease);
    for (const k of ["yaw", "distance", "height"]) camera[k] += (target[k] - camera[k]) * ease;
    const away = camera.distance * clamp(0.95 / aspect, 1, 1.75);
    const shake = (car.speed / SPEED) * 0.018;
    const at = [car.x - 0.25, 0.75, 0];
    const eye = [
      Math.min(12, at[0] + Math.sin(camera.yaw) * away) + Math.sin(time * 31) * shake,
      camera.height * clamp(0.8 / aspect, 1, 1.35) + Math.sin(time * 37) * shake,
      at[2] - Math.cos(camera.yaw) * away,
    ];
    const view = axes(eye, at);
    // The lens is shifted so the car is below the numbers, and on wide
    // screens also to the left of them.
    const shiftX = -0.5 * smooth(1.1, 1.8, aspect);
    const shiftY = mix(aspect < 0.8 ? -0.42 : -0.5, -0.4, smooth(1.1, 1.8, aspect));
    const zoom = 1 / Math.tan((40 * Math.PI) / 360);
    const near = 0.3, far = 700;
    const project = [
      zoom / aspect, 0, 0, 0,
      0, zoom, 0, 0,
      -shiftX, -shiftY, (far + near) / (near - far), -1,
      0, 0, (2 * far * near) / (near - far), 0,
    ];
    const viewProject = mul(project, lookAt(eye, view));

    // Light and shadow
    const sun = daylight(progress);
    const center = [car.x - 2, 0, 3];
    const sunEye = center.map((c, i) => c + sun.direction[i] * 60);
    const R = 27;
    const shadowProject = [1 / R, 0, 0, 0, 0, 1 / R, 0, 0, 0, 0, -1 / 60, 0, 0, 0, -1, 1];
    const shadowMatrix = mul(shadowProject, lookAt(sunEye, axes(sunEye, center)));

    // ---- Everything to draw: [mesh, matrix, texture, paint, look] ----
    const items = [];
    const paint = srgb(PAINT[document.documentElement.dataset.color] || PAINT.blue);
    const idle = Math.sin(time * 26) * 0.006 * (1 - car.speed / SPEED);

    if (time > blinkAt + 0.16) blinkAt = time + rnd(1.5, 4.5);
    const blink = Math.sin(clamp((time - blinkAt) / 0.16, 0, 1) * Math.PI);

    const addCar = (skin, color, x, z, yaw, size, rolling, phase, look, lids) => {
      const bob = Math.sin(time * 17 + phase) * 0.012 * (car.speed / SPEED) + idle;
      const lean = clamp(bendX * 45, -0.07, 0.07);
      const base = chain(move(x, 0, z), rotY(yaw), scale(...size));
      const squat = -0.05 * Math.exp(-Math.abs(state.elapsed - 0.7) * 1.5) * (state.running ? 1 : 0) + (car.after ? 0.05 * (car.speed / SPEED) : 0);
      const body = chain(base, move(0, bob, 0), rotZ(lean), rotX(squat));
      items.push([world.car, body, skin, color, look]);
      for (const wx of [-0.96, 0.96])
        for (const wz of [1.32, -1.32]) {
          const steer = wz > 0 ? clamp(-bendX * 120, -0.3, 0.3) + (car.after && car.speed > 1 ? 0.35 : 0) : 0;
          items.push([world.wheel, chain(base, move(wx, 0.46, wz), rotY(steer), rotX(rolling / 0.46)), skin, color, look]);
        }
      for (const ex of [-0.58, 0.58]) {
        const place = mul(body, move(ex, 1.0, 1.76));
        items.push([world.eye, mul(place, scale(0.29, 0.29, 0.29)), skin, color, look]);
        items.push([world.lid, chain(place, rotZ(ex * 0.35), rotX(mix(lids, 1.1, blink)), scale(0.31, 0.31, 0.31)), skin, color, look]);
      }
    };

    // The hero looks at the camera when it is in front, otherwise ahead.
    const front = smooth(1.6, 2.4, camera.yaw);
    const look = normalize([
      mix(Math.sin(time * 0.7) * 0.2, Math.sin(camera.yaw) * 0.75, front) * (car.after && car.after < 2.4 ? 0 : 1),
      mix(0.08, 0.16, front),
      1,
    ]);
    addCar(world.hero, paint, car.x, 0, car.spin - bendX * 25, [1, 1, 1], S, 0, look, car.after ? -0.95 : -0.6);

    // Rivals race along: they pass now and then, but Ziggy wins.
    RIVALS.forEach((r, i) => {
      const race = state.running ? smooth(0, 1, progress) : 0;
      const e = Math.min(state.elapsed, state.seconds);
      const fight = Math.sin(progress * Math.PI) * smooth(0, 4, state.running ? e : 0);
      let z = mix(r.from, r.to, race) + fight * (6 + Math.sin(e * 0.31 + i * 2.1) * 5) * (i === 2 ? 0.6 : 1);
      if (car.after) z = Math.min(r.to + (car.after ? 2 : 0), z);
      addCar(world.rivals[i], srgb(r.paint), r.lane + Math.sin(e * 0.6 + i * 2) * 0.15, z, -bendX * 25, r.scale, S + z, i * 3 + 1,
        normalize([0.35, 0.05, 1]), -0.45);
    });

    const scenery = [];
    const gates = []; // cast no shadow, it would darken the cars on the grid
    const firstChunk = Math.floor((S - 130) / CHUNK), lastChunk = Math.floor((S + 330) / CHUNK);
    const finishLine = car.finish + NOSE;
    const startLine = NOSE + 0.8;
    for (let i = firstChunk; i <= lastChunk; i++) {
      const from = i * CHUNK;
      const plain = [startLine, finishLine].some((g) => from < g + 32 && from + CHUNK > g - 20);
      const mesh = plain ? world.plain : world.scenery[Math.floor(hash(i) * world.scenery.length)];
      scenery.push([mesh, move(0, 0, from - S), world.signs]);
    }
    const gate = (mesh, s) => {
      if (s - S > -140 && s - S < 340) gates.push([mesh, move(0, 0, s - S), world.signs]);
    };
    // After a very short race the two gates would stand in each other.
    if (finishLine - startLine > 60) gate(world.start, startLine);
    else if (!state.running || S < 2) gate(world.start, startLine);
    if (state.running && !(finishLine - startLine <= 60 && S < 2)) gate(world.finish, finishLine);
    if (state.running && state.seconds >= 20)
      for (const f of [0.25, 0.5, 0.75]) gate(world.checkpoint, distanceAt(state.seconds * f));

    // ---- Shadow map ----
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, world.shadowBuffer);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    let u = world.shadow.u;
    gl.useProgram(world.shadow.p);
    gl.uniformMatrix4fv(u.uShadow, false, shadowMatrix);
    gl.uniform2f(u.uBend, bendX, bendY);
    const paintMesh = (mesh) => {
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
    };
    for (const [mesh, matrix] of [...items, ...scenery.filter(([, m]) => m[14] > -90 && m[14] < 60)]) {
      gl.uniformMatrix4fv(u.uModel, false, matrix);
      paintMesh(mesh);
    }

    // ---- Picture ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    const useLight = (uniforms) => {
      gl.uniform3fv(uniforms.uSun, sun.direction);
      gl.uniform3fv(uniforms.uSunColor, sun.color);
      gl.uniform3fv(uniforms.uZenith, sun.zenith);
      gl.uniform3fv(uniforms.uHorizon, sun.horizon);
      gl.uniform1f(uniforms.uEvening, progress * progress);
      gl.uniform1f(uniforms.uTime, time % 1000);
    };

    u = world.main.u;
    gl.useProgram(world.main.p);
    useLight(u);
    gl.uniformMatrix4fv(u.uView, false, viewProject);
    gl.uniformMatrix4fv(u.uShadow, false, shadowMatrix);
    gl.uniform2f(u.uBend, bendX, bendY);
    gl.uniform3fv(u.uCamera, eye);
    gl.uniform1f(u.uDistance, S % PATTERN);
    gl.uniform2f(u.uLines, startLine - S, state.running ? finishLine - S : 9999);
    gl.uniform1f(u.uCheer, car.after ? 0.6 : 0.22);
    gl.uniform1i(u.uTexture, 0);
    gl.uniform1i(u.uShadowMap, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, world.shadowMap);
    gl.activeTexture(gl.TEXTURE0);
    for (const [mesh, matrix, skin, color, gaze] of [...items, ...scenery, ...gates, [world.ground, move(0, 0, 0), world.signs]]) {
      gl.uniformMatrix4fv(u.uModel, false, matrix);
      gl.bindTexture(gl.TEXTURE_2D, skin);
      if (color) {
        gl.uniform3fv(u.uPaint, color);
        gl.uniform3fv(u.uLook, gaze);
      }
      paintMesh(mesh);
    }

    u = world.sky.u;
    gl.useProgram(world.sky.p);
    useLight(u);
    gl.uniform3fv(u.uRight, view.right);
    gl.uniform3fv(u.uUp, view.up);
    gl.uniform3fv(u.uBack, view.back);
    gl.uniform4f(u.uLens, aspect / zoom, 1 / zoom, shiftX, shiftY);
    gl.uniform1f(u.uHeading, heading);
    gl.depthFunc(gl.LEQUAL);
    gl.bindVertexArray(world.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    drawDust(car, S, dt, viewProject, bendX, bendY, (height * zoom) / 2, sun);
    gl.bindVertexArray(null);
  }

  function drawDust(car, S, dt, viewProject, bendX, bendY, pixels, sun) {
    // Smoke from the back wheels when speeding up and while spinning.
    const speedingUp = car.speed > 0.5 && !car.after && car.speed < SPEED * 0.85;
    const spinning = car.after > 0 && car.after < 2.2;
    if ((speedingUp || spinning) && dt > 0) {
      for (let i = 0; i < 4; i++) {
        const side = i % 2 ? 0.85 : -0.85, back = -1.4;
        const x = car.x + Math.cos(car.spin) * side + Math.sin(car.spin) * back;
        const z = -Math.sin(car.spin) * side + Math.cos(car.spin) * back;
        puff(x, 0.25, S + z, rnd(0.8, 1.4), rnd(-1.2, 1.2), rnd(0.4, 1.3), car.speed * 0.35 + rnd(-1, 1), rnd(0.7, 1.4), null);
      }
    }
    if (car.after > 0 && !confetti) {
      confetti = true;
      const colors = ["#ff3366", "#ffd43b", "#38d9a9", "#4dabf7", "#845ef7", "#ff922b", "#ffffff"].map(srgb);
      for (let i = 0; i < 260; i++) {
        const side = i % 2 ? 1 : -1;
        puff(side * rnd(8, 12), rnd(0.5, 3), car.finish + rnd(4, 34), rnd(0.1, 0.2), -side * rnd(1, 9), rnd(6, 15), rnd(-2, 4),
          rnd(4, 7), colors[i % colors.length], true);
      }
    }

    const data = [];
    const smoke = sun.horizon.map((c, i) => clamp(((c * 0.45 + sun.color[i] * 0.2) * 1.0) ** (1 / 2.2), 0, 1));
    dust = dust.filter((d) => (d.age += dt) < d.life);
    // Far away first, so near smoke covers it.
    for (const d of dust) {
      const slow = Math.exp(-dt * (d.square ? 0.9 : 1.6));
      d.vx *= slow;
      d.vs *= slow;
      if (d.square) d.vy = Math.max(-1.7, d.vy - 9 * dt);
      d.x += d.vx * dt + (d.square ? Math.sin(d.age * 5 + d.life * 9) * dt : 0);
      d.y = Math.max(0.03, d.y + d.vy * dt);
      d.s += d.vs * dt;
      const f = d.age / d.life;
      if (d.square) data.push(d.x, d.y, d.s - S, -d.size, ...d.color, 1);
      else data.push(d.x, d.y, d.s - S, d.size * (1 + f * 2.2), ...smoke, 0.32 * (1 - f) ** 1.5);
    }
    if (!data.length) return;
    const u = world.dust.u;
    gl.useProgram(world.dust.p);
    gl.uniformMatrix4fv(u.uView, false, viewProject);
    gl.uniform2f(u.uBend, bendX, bendY);
    gl.uniform1f(u.uPixels, pixels);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(world.dustVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, world.dustBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(data));
    gl.drawArrays(gl.POINTS, 0, data.length / 8);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // ---- Public API ----

  return {
    // Returns false when this device can't draw it.
    show() {
      restart();
      if (!world && !failed) {
        try {
          build();
        } catch (error) {
          console.warn(error);
          failed = true;
        }
      }
      canvas.hidden = failed;
      return !failed;
    },

    hide() {
      canvas.hidden = true;
    },

    // state: { running, elapsed, seconds }, in seconds since the start.
    draw,
  };
})();
