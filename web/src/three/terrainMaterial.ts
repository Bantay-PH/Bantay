import * as THREE from "three";

/* Static meshes carry final heights in position.y (CPU-built).
   Tiled meshes carry raw elevation + gradient; height and normal are computed
   here so vertical exaggeration can change smoothly with zoom. */

/* Near the scene's edge, heights can ease to sea level (uEdgeTaper), so the map meets the sea drawn beyond it
   (SeaBeyond) at the same height, with no step: ocean over the whole fade band, land over a narrow strip (uEdgeLand). */
const taperGlsl = /* glsl */ `
  uniform vec4 uBounds;
  uniform float uEdgeFade;
  uniform float uEdgeLand;
  uniform float uEdgeTaper;
  float edgeK(vec2 xz, float e) {
    if (uEdgeTaper < 0.5 || uEdgeFade <= 0.0) return 1.0;
    float d = min(min(xz.x - uBounds.x, uBounds.z - xz.x), min(xz.y - uBounds.y, uBounds.w - xz.y));
    return smoothstep(0.0, e >= 0.0 ? uEdgeFade * uEdgeLand : uEdgeFade, d);
  }
`;

const vertexStatic = /* glsl */ `
  attribute float elev;
  ${taperGlsl}
  varying vec2 vUv;
  varying float vElev;
  varying vec3 vNormalW;
  varying vec3 vWorld;
  void main() {
    vElev = elev;
    vUv = uv;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec3 p = position;
    p.y *= edgeK((modelMatrix * vec4(position.x, 0.0, position.z, 1.0)).xz, elev);
    vec4 w = modelMatrix * vec4(p, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const vertexTiled = /* glsl */ `
  attribute float elev;
  attribute vec2 grad;
  attribute float skirt;
  ${taperGlsl}
  uniform float uExag;
  uniform float uSeaExag;
  uniform float uUnit;
  varying vec2 vUv;
  varying float vElev;
  varying vec3 vNormalW;
  varying vec3 vWorld;
  void main() {
    vElev = elev;
    vUv = uv;
    float s = elev >= 0.0 ? uExag : uSeaExag;
    vec3 p = position;
    p.y = elev * s * edgeK((modelMatrix * vec4(position.x, 0.0, position.z, 1.0)).xz, elev) / uUnit - skirt;
    vNormalW = normalize(mat3(modelMatrix) * normalize(vec3(-s * grad.x, 1.0, -s * grad.y)));
    vec4 w = modelMatrix * vec4(p, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uLand[5];
  uniform vec3 uSea[3];
  uniform vec3 uRock;
  uniform vec3 uSun;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uMaxE;
  uniform float uMinE;
  uniform float uWaterLevel;
  uniform float uContour;
  uniform float uContourOpacity;
  uniform vec3 uRingCenter;
  uniform float uRingRadius;
  uniform vec3 uRingColor;
  uniform float uRingStrength;
  uniform float uOpacity;
  uniform float uTime;
  uniform vec4 uBounds;     // minX, minZ, maxX, maxZ (scene units)
  uniform float uEdgeFade;  // fade distance in scene units (0 = off)
  uniform float uEdgeLand;  // land fades over this share of it
  uniform vec3 uEdgeColor;  // what the edge fades to: the sea beyond the map, or the fog
  uniform sampler2D uMap;   // satellite imagery for this tile
  uniform vec4 uMapXform;   // uv offset (xy), scale (z), has-map (w)
  uniform float uImagery;   // 0 = relief style, 1 = satellite
  uniform vec4 uMerc;       // mercator bounds of the scene: x0, y0, x1, y1
  uniform vec2 uSize;       // scene size (x, z)
  uniform float uGrid;      // graticule spacing in degrees (0 = off)
  // Two optional data overlays draped on the ground (flood hazard, forecast rain, ...). Each is a
  // single-channel texture laid over a box in scene x,z; its value picks a colour along a 4-step ramp.
  uniform sampler2D uOvA;
  uniform vec4 uOvBoxA;     // x0, z0 (north-west), x1, z1 (south-east)
  uniform float uOvAmtA;    // 0 = off
  uniform vec3 uOvRampA[4];
  uniform sampler2D uOvB;
  uniform vec4 uOvBoxB;
  uniform float uOvAmtB;
  uniform vec3 uOvRampB[4];
  uniform vec4 uOvEdgesB;   // layer B's class edges, in texture units
  uniform float uOvDim;     // how far the ground is muted under the overlays
  uniform float uOvPx;      // device pixel ratio, so strokes keep their size on dense screens
  varying vec2 vUv;
  varying float vElev;
  varying vec3 vNormalW;
  varying vec3 vWorld;

  vec3 ramp5(float t) {
    t = clamp(t, 0.0, 1.0) * 4.0;
    if (t < 1.0) return mix(uLand[0], uLand[1], t);
    if (t < 2.0) return mix(uLand[1], uLand[2], t - 1.0);
    if (t < 3.0) return mix(uLand[2], uLand[3], t - 2.0);
    return mix(uLand[3], uLand[4], t - 3.0);
  }

  float contourLine(float value, float interval, float width) {
    float e = value / interval;
    float f = abs(fract(e - 0.5) - 0.5) / max(fwidth(e), 1e-5);
    return 1.0 - clamp(f / width, 0.0, 1.0);
  }

  void main() {
    float edge = 1e6;
    if (uEdgeFade > 0.0) {
      edge = min(min(vWorld.x - uBounds.x, uBounds.z - vWorld.x), min(vWorld.z - uBounds.y, uBounds.w - vWorld.z));
      if (edge < 0.0) discard;
    }
    vec3 n = normalize(vNormalW);
    float slope = clamp(1.0 - n.y, 0.0, 1.0);
    vec3 sun = normalize(uSun);
    float diff = max(dot(n, sun), 0.0);
    float hemi = 0.55 + 0.45 * n.y;

    vec3 col;
    bool underwater = vElev <= uWaterLevel;
    if (underwater) {
      float d = clamp((uWaterLevel - vElev) / max(uWaterLevel - uMinE, 1.0), 0.0, 1.0);
      d = pow(d, 0.45);
      col = d < 0.5 ? mix(uSea[0], uSea[1], d * 2.0) : mix(uSea[1], uSea[2], d * 2.0 - 1.0);
    } else {
      float t = pow(clamp((vElev - uWaterLevel) / max(uMaxE - uWaterLevel, 1.0), 0.0, 1.0), 0.62);
      col = ramp5(t);
      col = mix(col, uRock, smoothstep(0.18, 0.55, slope) * 0.75);
    }

    float img = 0.0;
    if (uImagery > 0.001 && uMapXform.w > 0.5) {
      vec3 sat = texture2D(uMap, uMapXform.xy + vUv * uMapXform.z).rgb;
      float l = dot(sat, vec3(0.299, 0.587, 0.114));
      // residual clouds in the mosaic: bright + unsaturated -> fall back to relief shading
      float chroma = max(max(sat.r, sat.g), sat.b) - min(min(sat.r, sat.g), sat.b);
      float cloud = smoothstep(0.3, 0.5, l) * (1.0 - smoothstep(0.06, 0.15, chroma));
      // Coastline fix: the DEM's coastal cells come from coarse (~1-2 km)
      // bathymetry, so "elevation <= 0" alone draws a blocky shore. Near sea level,
      // let the imagery decide: dark, blue-dominant pixels are water (dark forest
      // is green-dominant), anything else is land.
      float wet = (1.0 - smoothstep(0.07, 0.14, l)) * smoothstep(-0.01, 0.015, sat.b - sat.g);
      float nearSea = 1.0 - smoothstep(4.0, 30.0, abs(vElev - uWaterLevel));
      // reconnaissance grade: desaturated, cool cast, a touch of contrast
      sat = mix(vec3(l), sat, 0.48) * vec3(0.92, 1.0, 1.05) * 1.12;
      sat = pow(max(sat, vec3(0.0)), vec3(1.1));
      float seaK;
      if (underwater) {
        seaK = mix(0.22, 1.0, nearSea * (1.0 - wet) * uImagery);  // DEM says sea, imagery says land
      } else {
        float w = nearSea * wet * uImagery;                     // DEM says land, imagery says sea
        col = mix(col, uSea[0], w);
        seaK = mix(1.0, 0.22, w);
      }
      img = uImagery * seaK * (1.0 - 0.85 * cloud);  // keep bathymetry at sea; hide clouds
      col = mix(col, sat, img);
    }
    // imagery already contains real shadows: soften the synthetic relief light
    vec3 lit = col * (mix(0.30, 0.62, img) * hemi + mix(1.15, 0.62, img) * diff);
    vec3 viewDir = normalize(cameraPosition - vWorld);
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
    lit += col * rim * 0.35;

    if (uContour > 0.0) {
      float minor = contourLine(vElev, uContour, 1.0);
      float major = contourLine(vElev, uContour * 5.0, 1.3);
      float k = underwater ? 0.0 : 1.0;
      float kMajor = underwater ? 0.22 : 1.0;
      lit += vec3(0.9, 0.85, 0.78) * (minor * 0.022 * k + major * 0.06 * kMajor) * uContourOpacity * (1.0 - 0.7 * img);
    }

    if (uRingStrength > 0.0) {
      float d = length(vWorld.xz - uRingCenter.xz);
      float w = fwidth(d) * 1.5;
      float ring = 1.0 - smoothstep(0.0, w, abs(d - uRingRadius));
      float inside = (1.0 - smoothstep(uRingRadius - w, uRingRadius, d)) * 0.015;
      float pulse = 0.75 + 0.25 * sin(uTime * 1.6);
      lit += uRingColor * (ring * 1.6 * pulse + inside) * uRingStrength;
    }

    float ovOn = max(uOvAmtA, uOvAmtB);
    if (ovOn > 0.001) {
      // mute the ground under data layers (darker, greyer, cooler) so their colours stay clean
      float g = dot(lit, vec3(0.299, 0.587, 0.114));
      lit = mix(lit, vec3(g) * vec3(0.78, 0.87, 1.0) * 0.62, uOvDim * ovOn);
    }
    // A: a filled layer (flood-prone land). Faint values stay faint instead of smearing.
    if (uOvAmtA > 0.001) {
      vec2 q = (vWorld.xz - uOvBoxA.xy) / (uOvBoxA.zw - uOvBoxA.xy);
      if (q.x >= 0.0 && q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0) {
        float v = texture2D(uOvA, q).r;
        // four bands with crisp, anti-aliased edges, like a printed hazard map: zoomed in, the
        // coarse grid reads as clean shapes instead of a blur
        float w = fwidth(v) * 1.2 + 0.004;
        float b1 = smoothstep(0.10 - w, 0.10 + w, v), b2 = smoothstep(0.33 - w, 0.33 + w, v);
        float b3 = smoothstep(0.58 - w, 0.58 + w, v), b4 = smoothstep(0.82 - w, 0.82 + w, v);
        vec3 c = mix(mix(mix(uOvRampA[0], uOvRampA[1], b2), uOvRampA[2], b3), uOvRampA[3], b4);
        lit = mix(lit, c * (0.82 + 0.28 * diff), uOvAmtA * b1 * mix(0.6, 0.95, b3));
      }
    }
    // B: a classed layer (forecast rain) drawn as slanted strokes with a contour at each class edge,
    // so it sits over layer A without blending into it. Strokes keep one size on screen at any zoom.
    if (uOvAmtB > 0.001) {
      vec2 q = (vWorld.xz - uOvBoxB.xy) / (uOvBoxB.zw - uOvBoxB.xy);
      if (q.x >= 0.0 && q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0) {
        float v = texture2D(uOvB, q).r;
        vec4 E = uOvEdgesB;
        if (v > E.x * 0.6) {
          float cls = step(E.x, v) + step(E.y, v) + step(E.z, v) + step(E.w, v); // 0 below the first edge .. 4
          float k = clamp((cls - 1.0) / 3.0, 0.0, 1.0);
          vec3 c = cls < 1.5 ? uOvRampB[0] : cls < 2.5 ? uOvRampB[1] : cls < 3.5 ? uOvRampB[2] : uOvRampB[3];
          float s = fract((gl_FragCoord.x + gl_FragCoord.y) / (mix(13.0, 7.0, k) * uOvPx));
          float wd = mix(0.16, 0.4, k);
          float stroke = smoothstep(0.0, 0.07, s) * (1.0 - smoothstep(wd, wd + 0.07, s));
          float fw = fwidth(v) * 1.5 + 0.00001;
          float edge = max(max(1.0 - smoothstep(0.0, fw, abs(v - E.x)), 1.0 - smoothstep(0.0, fw, abs(v - E.y))),
                           max(1.0 - smoothstep(0.0, fw, abs(v - E.z)), 1.0 - smoothstep(0.0, fw, abs(v - E.w))));
          float a = step(0.5, cls) * (0.03 + 0.03 * cls + stroke * (0.2 + 0.13 * cls)) + edge * (0.5 + 0.1 * cls);
          lit = mix(lit, c, uOvAmtB * clamp(a, 0.0, 0.95));
        }
      }
    }

    if (uGrid > 0.0) {
      float mx = mix(uMerc.x, uMerc.z, vWorld.x / uSize.x + 0.5);
      float my = mix(uMerc.w, uMerc.y, vWorld.z / uSize.y + 0.5);
      float lon = degrees(mx / 6378137.0);
      float t = my / 6378137.0;
      float lat = degrees(atan((exp(t) - exp(-t)) * 0.5));
      float g = max(contourLine(lon, uGrid, 1.3), contourLine(lat, uGrid, 1.3));
      lit = mix(lit, vec3(0.62, 0.82, 0.76), g * 0.085);
    }

    float dist = length(cameraPosition - vWorld);
    float fog = smoothstep(uFogNear, uFogFar, dist);
    lit = mix(lit, uFogColor, fog);
    if (uEdgeFade > 0.0) lit = mix(mix(uEdgeColor, uFogColor, fog), lit, smoothstep(0.0, vElev >= 0.0 ? uEdgeFade * uEdgeLand : uEdgeFade, edge));

    gl_FragColor = vec4(lit, uOpacity);
    #include <colorspace_fragment>
  }
`;

const c = (hex: string) => new THREE.Color(hex);
const BLANK = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
BLANK.needsUpdate = true;

/** A material for one tile: shares every uniform with `base` except the imagery. */
export function tileMaterial(base: THREE.ShaderMaterial): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: base.vertexShader,
    fragmentShader: base.fragmentShader,
    transparent: true,
    uniforms: { ...base.uniforms, uMap: { value: BLANK }, uMapXform: { value: new THREE.Vector4(0, 0, 1, 0) } },
  });
  return m;
}

export interface TerrainMaterialOptions {
  minE: number;
  maxE: number;
  waterLevel: number;
  contour: number;
  fogColor?: string;
  fogNear: number;
  fogFar: number;
  /** fade-out distance at the scene bounds, in scene units */
  edgeFade?: number;
  /** colour the edge fades to (default: the fog colour) */
  edgeColor?: string;
  /** land fades over this share of edgeFade (default 1: the same band as the sea) */
  edgeLand?: number;
  /** ease heights to sea level across the fade band, to meet SeaBeyond without a step */
  edgeTaper?: boolean;
  bounds?: [number, number, number, number];
  merc?: [number, number, number, number];
  size?: [number, number];
  land?: string[];
  sea?: string[];
}

export function createTerrainMaterial(o: TerrainMaterialOptions, mode: "static" | "tiled" = "static"): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: mode === "tiled" ? vertexTiled : vertexStatic,
    fragmentShader: fragment,
    transparent: false,
    uniforms: {
      uLand: { value: (o.land ?? ["#1a2620", "#2b3a2d", "#4a4a37", "#6e5d4d", "#b5a594"]).map(c) },
      uSea: { value: (o.sea ?? ["#1f5f6e", "#0f3150", "#060d1c"]).map(c) },
      uRock: { value: c("#5a4c44") },
      uSun: { value: new THREE.Vector3(-0.55, 0.62, -0.42) },
      uFogColor: { value: c(o.fogColor ?? "#07080a") },
      uFogNear: { value: o.fogNear },
      uFogFar: { value: o.fogFar },
      uMinE: { value: o.minE },
      uMaxE: { value: o.maxE },
      uWaterLevel: { value: o.waterLevel },
      uContour: { value: o.contour },
      uContourOpacity: { value: 1 },
      uRingCenter: { value: new THREE.Vector3() },
      uRingRadius: { value: 0 },
      uRingColor: { value: c("#f47a2e") },
      uRingStrength: { value: 0 },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
      uBounds: { value: new THREE.Vector4(...(o.bounds ?? [-1e6, -1e6, 1e6, 1e6])) },
      uEdgeFade: { value: o.edgeFade ?? 0 },
      uEdgeColor: { value: c(o.edgeColor ?? o.fogColor ?? "#07080a") },
      uEdgeLand: { value: o.edgeLand ?? 1 },
      uEdgeTaper: { value: o.edgeTaper ? 1 : 0 },
      uExag: { value: 1 },
      uSeaExag: { value: 1 },
      uUnit: { value: 1000 },
      uMap: { value: BLANK },
      uMapXform: { value: new THREE.Vector4(0, 0, 1, 0) },
      uImagery: { value: 0 },
      uMerc: { value: new THREE.Vector4(...(o.merc ?? [0, 0, 1, 1])) },
      uSize: { value: new THREE.Vector2(...(o.size ?? [1, 1])) },
      uGrid: { value: 0 },
      uOvA: { value: BLANK },
      uOvBoxA: { value: new THREE.Vector4(0, 0, 1, 1) },
      uOvAmtA: { value: 0 },
      uOvRampA: { value: [c("#000"), c("#000"), c("#000"), c("#000")] },
      uOvB: { value: BLANK },
      uOvBoxB: { value: new THREE.Vector4(0, 0, 1, 1) },
      uOvAmtB: { value: 0 },
      uOvRampB: { value: [c("#000"), c("#000"), c("#000"), c("#000")] },
      uOvEdgesB: { value: new THREE.Vector4(0.25, 0.5, 0.75, 1) },
      uOvDim: { value: 0.75 },
      uOvPx: { value: 1 },
    },
  });
}
