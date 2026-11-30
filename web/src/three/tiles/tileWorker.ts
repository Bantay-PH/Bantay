/// <reference lib="webworker" />
/* Fetches a Terrarium elevation tile, decodes it and builds mesh attributes.
   Runs off the main thread so streaming terrain never stalls rendering. */

interface Req {
  id: number;
  z: number; x: number; y: number;
  seg: number;
  // mercator -> scene mapping
  mx0: number; mx1: number; my0: number; my1: number; sizeX: number; sizeZ: number; unitM: number;
  skirt: number;
}

const URL_T = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium";
const R = 6378137;
const WORLD = 2 * Math.PI * R;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

async function decode(z: number, x: number, y: number): Promise<Float32Array> {
  const res = await fetch(`${URL_T}/${z}/${x}/${y}.png`);
  if (!res.ok) throw new Error(`tile ${z}/${x}/${y}: ${res.status}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  if (!canvas) {
    canvas = new OffscreenCanvas(256, 256);
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  }
  ctx!.clearRect(0, 0, 256, 256);
  ctx!.drawImage(bmp, 0, 0);
  bmp.close();
  const px = ctx!.getImageData(0, 0, 256, 256).data;
  const e = new Float32Array(256 * 256);
  for (let i = 0; i < e.length; i++) e[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  return e;
}

const clamp = (v: number) => Math.min(Math.max(v, 0), 254.999);

function sample(e: Float32Array, fx: number, fy: number): number {
  const x = Math.min(Math.max(fx, 0), 254.999), y = Math.min(Math.max(fy, 0), 254.999);
  const x0 = x | 0, y0 = y | 0, ax = x - x0, ay = y - y0;
  const i = y0 * 256 + x0;
  return e[i] * (1 - ax) * (1 - ay) + e[i + 1] * ax * (1 - ay) + e[i + 256] * (1 - ax) * ay + e[i + 257] * ax * ay;
}

self.onmessage = async (ev: MessageEvent<Req>) => {
  const r = ev.data;
  try {
    const e = await decode(r.z, r.x, r.y);
    const n = r.seg + 1;
    const tile = WORLD / 2 ** r.z;
    const left = -WORLD / 2 + r.x * tile;
    const top = WORLD / 2 - r.y * tile;
    const kx = r.sizeX / (r.mx1 - r.mx0);
    const kz = r.sizeZ / (r.my1 - r.my0);
    const pxM = tile / 256; // mercator metres per pixel
    const skirtCount = 4 * r.seg;
    const total = n * n + skirtCount + 4;
    const pos = new Float32Array(total * 3);
    const elev = new Float32Array(total);
    const grad = new Float32Array(total * 2);
    const skirt = new Float32Array(total);
    const uv = new Float32Array(total * 2); // (0,0) = north-west corner, matches image rows
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const fx = (i / r.seg) * 256 - 0.5;
        const fy = (j / r.seg) * 256 - 0.5;
        const mx = left + (i / r.seg) * tile;
        const my = top - (j / r.seg) * tile;
        pos[k * 3] = (mx - r.mx0) * kx - r.sizeX / 2;
        pos[k * 3 + 1] = 0;
        pos[k * 3 + 2] = (r.my1 - my) * kz - r.sizeZ / 2;
        uv[k * 2] = i / r.seg;
        uv[k * 2 + 1] = j / r.seg;
        const h = sample(e, fx, fy);
        elev[k] = h;
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
        // Central differences; at tile edges the stencil is clamped, so divide by the
        // distance actually sampled (otherwise edges get half the slope -> lighting seams).
        const step = Math.max(1, 256 / r.seg);
        const xa = clamp(fx - step), xb = clamp(fx + step), ya = clamp(fy - step), yb = clamp(fy + step);
        const dedx = (sample(e, xb, fy) - sample(e, xa, fy)) / (Math.max(xb - xa, 1e-3) * pxM);
        const dedy = (sample(e, fx, yb) - sample(e, fx, ya)) / (Math.max(yb - ya, 1e-3) * pxM); // +fy = south = -my
        grad[k * 2] = dedx / (kx * r.unitM);
        grad[k * 2 + 1] = dedy / (kz * r.unitM);
      }
    }
    // skirts: duplicate edge vertices, pushed down in the shader to hide LOD cracks
    const edge: number[] = [];
    for (let i = 0; i < n; i++) edge.push(i); // top
    for (let j = 1; j < n; j++) edge.push(j * n + (n - 1)); // right
    for (let i = n - 2; i >= 0; i--) edge.push((n - 1) * n + i); // bottom
    for (let j = n - 2; j >= 1; j--) edge.push(j * n); // left
    const base = n * n;
    edge.forEach((src, q) => {
      const d = base + q;
      pos[d * 3] = pos[src * 3];
      pos[d * 3 + 2] = pos[src * 3 + 2];
      elev[d] = elev[src];
      grad[d * 2] = grad[src * 2];
      grad[d * 2 + 1] = grad[src * 2 + 1];
      uv[d * 2] = uv[src * 2];
      uv[d * 2 + 1] = uv[src * 2 + 1];
      skirt[d] = r.skirt;
    });
    const tris = r.seg * r.seg * 6 + edge.length * 6;
    const index = new Uint32Array(tris);
    let t = 0;
    for (let j = 0; j < r.seg; j++) {
      for (let i = 0; i < r.seg; i++) {
        const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
        index[t++] = a; index[t++] = c; index[t++] = b;
        index[t++] = b; index[t++] = c; index[t++] = d;
      }
    }
    for (let q = 0; q < edge.length; q++) {
      const a = edge[q], b = edge[(q + 1) % edge.length];
      const sa = base + q, sb = base + ((q + 1) % edge.length);
      index[t++] = a; index[t++] = b; index[t++] = sa;
      index[t++] = b; index[t++] = sb; index[t++] = sa;
    }
    (self as unknown as Worker).postMessage(
      { id: r.id, ok: true, pos, elev, grad, skirt, uv, index: index.subarray(0, t), lo, hi },
      [pos.buffer, elev.buffer, grad.buffer, skirt.buffer, uv.buffer, index.buffer],
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: r.id, ok: false, error: String(err) });
  }
};
