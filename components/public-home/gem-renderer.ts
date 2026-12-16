import { GEM_FACES, GEM_VERTS } from "./gem-data";

/**
 * Le moteur de la pierre Jarvia — partagé par le diamant du hero
 * (`HeroDiamond`) et le logo de la barre du haut (`GemMark`).
 *
 * La taille (16 côtés, pavillon profond : la silhouette du logo) est modélisée
 * dans Blender et rendue en Cycles pour servir de référence
 * (`scripts/blender/hero-gem.py`). Ici, un shader WebGL2 la retrace pixel par
 * pixel : réflexion de surface, réfraction à l'entrée, rebonds internes contre
 * chaque facette (réflexion totale comprise), puis sortie avec dispersion — le
 * « feu » — en trois longueurs d'onde. Le studio qui l'éclaire est une
 * fonction, la même que l'environnement du rendu Blender : zéro image, zéro
 * modèle 3D téléchargé, pas de three.js.
 *
 * Seuls les pixels de la pierre calculent (on dessine ses triangles, pas un
 * plein écran), et les boucles ont des bornes uniformes : le compilateur ne
 * les déroule pas (compilation instantanée, même sous Windows/ANGLE).
 *
 * Ce module ne fait que dessiner : la boucle d'animation, la taille du canvas
 * et le moment où l'on s'arrête restent à chaque composant.
 */

export type GemLook = {
  /** Intensité de la lumière. */
  gain: number;
  /** Opacité minimale sur la pierre (1 = opaque, 0 = son noir laisse voir le fond). */
  body: number;
  /** Arêtes lumineuses, le trait du logo, par-dessus la pierre. 0 = aucune. */
  edge: number;
  /** Rebonds internes tracés. Au-delà de 6, l'œil ne voit plus la différence. */
  bounces: number;
  /** Recul de la caméra : 5,4 cadre la pierre à ~86 % de la hauteur. */
  camZ: number;
  /** Fond du canvas : transparent, ou noir opaque (le logo, posé sur noir). */
  opaque?: boolean;
};

export type GemRenderer = {
  /** À appeler après avoir changé `canvas.width` / `canvas.height`. */
  resize: () => void;
  /** Dessine la pierre tournée de rx, ry, rz (radians, R = Rz · Ry · Rx). */
  draw: (rx: number, ry: number, rz: number) => void;
  dispose: () => void;
};

const VERT = `#version 300 es
in vec3 aPos;
in vec3 aNor;
uniform mat3 uRot;
uniform mat4 uProj;
uniform float uCamZ;
out vec3 vPos;
out vec3 vNor;
void main() {
  vPos = aPos;
  vNor = aNor;
  vec3 w = uRot * aPos;
  gl_Position = uProj * vec4(w.xy, w.z - uCamZ, 1.0);
}`;

const frag = (planes: number) => `#version 300 es
precision highp float;
in vec3 vPos;
in vec3 vNor;
uniform mat3 uRot;
uniform vec3 uCam;
uniform vec4 uPlanes[${planes}];
uniform int uCount;
uniform int uBounces;
uniform float uGain;
uniform float uBody;
out vec4 outColor;

const float PI = 3.14159265;
const float IOR = 2.417;
const vec3 IORS = vec3(2.392, 2.417, 2.448);
const float F0 = 0.172;

float wrapA(float a) { return mod(a + PI, 2.0 * PI) - PI; }
float lobe(float az, float h, float a0, float h0, float wa, float wh) {
  float da = wrapA(az - a0) / wa;
  float dh = (h - h0) / wh;
  return exp(-da * da - dh * dh);
}
float strip(float az, float a0) {
  return 1.0 - smoothstep(0.05, 0.09, abs(wrapA(az - a0)));
}

// Le studio : boîte à lumière au zénith, quatre bandes verticales, une ligne
// d'horizon, un contre-jour améthyste et un champagne. Identique à
// l'environnement du rendu Blender de référence.
vec3 env(vec3 dg) {
  vec3 d = uRot * dg;
  float h = d.y;
  float az = atan(d.x, d.z);
  float base = 0.015 + 0.07 * smoothstep(-0.35, 0.9, h);
  float white = 5.0 * smoothstep(0.78, 0.9, h);
  float sv = 1.0 - smoothstep(0.45, 0.6, abs(h - 0.05));
  white += 3.2 * sv * (strip(az, 0.85) + strip(az, -0.85) + strip(az, 2.25) + strip(az, -2.25));
  white += 0.5 * exp(-(h / 0.05) * (h / 0.05));
  vec3 c = vec3(base + white);
  c += lobe(az, h, -2.5, 0.15, 0.45, 0.35) * vec3(0.55, 0.40, 1.0) * 2.0;
  c += lobe(az, h, 2.0, -0.15, 0.40, 0.30) * vec3(1.0, 0.82, 0.55) * 1.8;
  float fl = 1.0 - smoothstep(-0.6, -0.25, h);
  return c * (1.0 - 0.85 * fl);
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec3 n = normalize(vNor);
  vec3 v = normalize(vPos - uCam);
  float ci = clamp(-dot(v, n), 0.0, 1.0);
  float F = F0 + (1.0 - F0) * pow(1.0 - ci, 5.0);
  vec3 col = F * env(reflect(v, n));
  vec3 p = vPos;
  vec3 d = refract(v, n, 1.0 / IOR);
  float thr = 1.0 - F;
  for (int b = 0; b < uBounces; b++) {
    // Pierre convexe : la sortie est le plus proche des plans que le rayon
    // traverse en s'éloignant.
    float tmin = 1e4;
    vec3 nx = vec3(0.0, 1.0, 0.0);
    for (int k = 0; k < uCount; k++) {
      vec4 pl = uPlanes[k];
      float dn = dot(d, pl.xyz);
      if (dn > 1e-5) {
        float t = (pl.w - dot(p, pl.xyz)) / dn;
        if (t < tmin) { tmin = t; nx = pl.xyz; }
      }
    }
    p += d * tmin;
    float c = dot(d, nx);
    float k2 = 1.0 - IOR * IOR * (1.0 - c * c);
    if (k2 > 0.0) {
      // Une part sort (avec son feu), le reste repart dans la pierre.
      float Fi = F0 + (1.0 - F0) * pow(1.0 - sqrt(k2), 5.0);
      vec3 dg = refract(d, -nx, IOR);
      vec3 dr = refract(d, -nx, IORS.r);
      vec3 db = refract(d, -nx, IORS.b);
      if (dot(dr, dr) < 0.5) dr = dg;
      if (dot(db, db) < 0.5) db = dg;
      vec3 fire = vec3(env(dr).r, env(dg).g, env(db).b);
      // Trois longueurs d'onde seulement : on adoucit, sinon aplats primaires.
      fire = mix(vec3(dot(fire, vec3(0.3333))), fire, 0.7);
      col += thr * (1.0 - Fi) * fire;
      thr *= Fi;
    }
    d = reflect(d, nx);
  }
  col += thr * 0.25 * env(d);
  vec3 x = col * uGain;
  // Hautes lumières désaturées (comme AgX) : la pierre reste blanche.
  float lum = dot(x, vec3(0.2126, 0.7152, 0.0722));
  x = mix(x, vec3(lum), smoothstep(0.6, 2.5, lum) * 0.65);
  vec3 m = pow(aces(x), vec3(1.0 / 2.2));
  m = mix(m, m * m * (3.0 - 2.0 * m), 0.6);
  // Alpha prémultiplié valide : le noir de la pierre laisse voir le fond.
  outColor = vec4(m, max(max(m.r, m.g), max(m.b, uBody)));
}`;

const EDGE_VERT = `#version 300 es
in vec3 aPos;
uniform mat3 uRot;
uniform mat4 uProj;
uniform float uCamZ;
out float vY;
void main() {
  vY = aPos.y;
  vec3 w = uRot * aPos;
  gl_Position = uProj * vec4(w.xy, w.z - uCamZ, 1.0);
}`;

const EDGE_FRAG = `#version 300 es
precision mediump float;
in float vY;
uniform float uEdge;
out vec4 outColor;
void main() {
  // Plus vif vers la pointe, comme le logo.
  float k = uEdge * mix(1.0, 0.55, smoothstep(-1.4, 1.5, vY));
  outColor = vec4(vec3(k), k);
}`;

type Mesh = {
  planes: Float32Array;
  pos: Float32Array;
  nor: Float32Array;
  edges: Float32Array;
};

let meshCache: Mesh | null = null;

/** Triangles à plat, plans des facettes et arêtes, depuis la géométrie Blender. */
function mesh(): Mesh {
  if (meshCache) return meshCache;
  const V = (i: number) => [GEM_VERTS[i * 3], GEM_VERTS[i * 3 + 1], GEM_VERTS[i * 3 + 2]];
  const count = GEM_VERTS.length / 3;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < count; i++) {
    const [x, y, z] = V(i);
    cx += x / count;
    cy += y / count;
    cz += z / count;
  }
  const planes: number[] = [];
  const pos: number[] = [];
  const nor: number[] = [];
  const edges: number[] = [];
  const seen = new Set<string>();
  for (const f of GEM_FACES) {
    // Normale de Newell, orientée vers l'extérieur.
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let fx = 0;
    let fy = 0;
    let fz = 0;
    for (let i = 0; i < f.length; i++) {
      const a = V(f[i]);
      const b = V(f[(i + 1) % f.length]);
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
      fx += a[0] / f.length;
      fy += a[1] / f.length;
      fz += a[2] / f.length;
    }
    const l = Math.hypot(nx, ny, nz);
    nx /= l;
    ny /= l;
    nz /= l;
    let face = f;
    if (nx * (fx - cx) + ny * (fy - cy) + nz * (fz - cz) < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      face = [...f].reverse();
    }
    const v0 = V(face[0]);
    planes.push(nx, ny, nz, nx * v0[0] + ny * v0[1] + nz * v0[2]);
    for (let i = 1; i < face.length - 1; i++) {
      for (const idx of [face[0], face[i], face[i + 1]]) {
        pos.push(...V(idx));
        nor.push(nx, ny, nz);
      }
    }
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(...V(a), ...V(b));
      }
    }
  }
  meshCache = {
    planes: new Float32Array(planes),
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    edges: new Float32Array(edges),
  };
  return meshCache;
}

/** R = Rz · Ry · Rx (ordre des rotations de la landing), colonne-major. */
function rotation(rx: number, ry: number, rz: number) {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cr = Math.cos(rz);
  const sr = Math.sin(rz);
  return new Float32Array([
    cr * cy, sr * cy, -sy,
    cr * sy * sx - sr * cx, sr * sy * sx + cr * cx, cy * sx,
    cr * sy * cx + sr * sx, sr * sy * cx - cr * sx, cy * cx,
  ]);
}

function perspective(aspect: number) {
  const f = 1 / Math.tan((35 * Math.PI) / 180 / 2);
  const near = 0.1;
  const far = 50;
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ]);
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const prog = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(prog, sh);
    gl.deleteShader(sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function attribute(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
  name: string,
  data: Float32Array,
) {
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, name);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  return buf;
}

/**
 * Prépare la pierre sur `canvas`. `null` si WebGL2 manque ou si le shader est
 * refusé : l'appelant garde alors son repli (rien, ou une image).
 */
export function createGemRenderer(
  canvas: HTMLCanvasElement,
  look: GemLook,
  context?: WebGLContextAttributes,
): GemRenderer | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    ...context,
  });
  if (!gl) return null;

  const m = mesh();
  const planeCount = m.planes.length / 4;
  const gem = program(gl, VERT, frag(planeCount));
  if (!gem) return null;
  const edge = look.edge > 0 ? program(gl, EDGE_VERT, EDGE_FRAG) : null;

  const U = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
  const gemVao = gl.createVertexArray();
  gl.bindVertexArray(gemVao);
  const posBuf = attribute(gl, gem, "aPos", m.pos);
  const norBuf = attribute(gl, gem, "aNor", m.nor);
  gl.useProgram(gem);
  gl.uniform4fv(U(gem, "uPlanes"), m.planes);
  gl.uniform1i(U(gem, "uCount"), planeCount);
  gl.uniform1i(U(gem, "uBounces"), look.bounces);
  gl.uniform1f(U(gem, "uGain"), look.gain);
  gl.uniform1f(U(gem, "uBody"), look.body);
  gl.uniform1f(U(gem, "uCamZ"), look.camZ);
  const gemRot = U(gem, "uRot");
  const gemProj = U(gem, "uProj");
  const gemCam = U(gem, "uCam");

  const edgeVao = edge ? gl.createVertexArray() : null;
  let edgeBuf: WebGLBuffer | null = null;
  if (edge) {
    gl.bindVertexArray(edgeVao);
    edgeBuf = attribute(gl, edge, "aPos", m.edges);
    gl.useProgram(edge);
    gl.uniform1f(U(edge, "uEdge"), look.edge);
    gl.uniform1f(U(edge, "uCamZ"), look.camZ);
  }
  const edgeRot = edge && U(edge, "uRot");
  const edgeProj = edge && U(edge, "uProj");

  gl.enable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, look.opaque ? 1 : 0);

  let proj = perspective(1);
  const resize = () => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    proj = perspective(canvas.width / canvas.height);
  };
  resize();

  const draw = (rx: number, ry: number, rz: number) => {
    const r = rotation(rx, ry, rz);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(gem);
    gl.bindVertexArray(gemVao);
    gl.disable(gl.BLEND);
    gl.uniformMatrix3fv(gemRot, false, r);
    gl.uniformMatrix4fv(gemProj, false, proj);
    // La caméra dans le repère de la pierre : Rᵀ · (0, 0, z).
    gl.uniform3f(gemCam, r[2] * look.camZ, r[5] * look.camZ, r[8] * look.camZ);
    gl.drawArrays(gl.TRIANGLES, 0, m.pos.length / 3);
    if (edge) {
      // Arêtes vues à travers la pierre, ajoutées à la lumière.
      gl.useProgram(edge);
      gl.bindVertexArray(edgeVao);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniformMatrix3fv(edgeRot, false, r);
      gl.uniformMatrix4fv(edgeProj, false, proj);
      gl.drawArrays(gl.LINES, 0, m.edges.length / 3);
    }
  };

  const dispose = () => {
    gl.deleteBuffer(posBuf);
    gl.deleteBuffer(norBuf);
    if (edgeBuf) gl.deleteBuffer(edgeBuf);
    gl.deleteVertexArray(gemVao);
    if (edgeVao) gl.deleteVertexArray(edgeVao);
    gl.deleteProgram(gem);
    if (edge) gl.deleteProgram(edge);
  };

  return { resize, draw, dispose };
}
