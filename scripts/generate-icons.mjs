/**
 * Generates crisp, anti-aliased PNG extension icons (16, 32, 48, 128) in both
 * "active" (blue-teal shield with checkmark) and "paused" (muted slate shield)
 * variants using only Node's built-in zlib module (zero native dependencies).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const OUT_DIR = path.resolve(process.cwd(), 'assets', 'icons');

// Standard PNG CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Signed distance to a classic shield shape in normalized coordinates [-1, 1].
 */
function insideShield(nx, ny) {
  const ax = Math.abs(nx);
  // Top gentle curve peaking slightly at center
  const topY = -0.82 + 0.12 * ax * ax;
  if (ny < topY) return false;
  if (ny > 0.88) return false;

  // Width narrows smoothly toward bottom point
  let maxHalfWidth;
  if (ny <= 0.05) {
    // Upper torso of shield
    const t = (ny - topY) / (0.05 - topY);
    maxHalfWidth = 0.74 - 0.04 * t;
  } else {
    // Taper to bottom tip
    const t = (ny - 0.05) / (0.88 - 0.05);
    maxHalfWidth = 0.70 * Math.pow(Math.max(0, 1 - t), 0.72);
  }
  return ax <= maxHalfWidth;
}

/**
 * Distance from point (px, py) to segment (ax, ay)-(bx, by).
 */
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function sampleColor(nx, ny, variant) {
  if (!insideShield(nx, ny)) {
    return [0, 0, 0, 0];
  }

  // Subtle inner highlight border
  const inner = insideShield(nx * 1.12, ny * 1.10);

  let r, g, b;
  if (variant === 'active') {
    // Rich indigo-to-teal shield gradient
    const grad = Math.max(0, Math.min(1, (ny + 0.85) / 1.75));
    if (inner) {
      r = Math.round(28 + grad * 10);
      g = Math.round(126 + grad * 52);
      b = Math.round(214 - grad * 30);
    } else {
      r = Math.round(20 + grad * 8);
      g = Math.round(98 + grad * 38);
      b = Math.round(176 - grad * 22);
    }

    // Crisp white checkmark
    const d1 = distToSegment(nx, ny, -0.32, 0.02, -0.08, 0.28);
    const d2 = distToSegment(nx, ny, -0.08, 0.28, 0.36, -0.22);
    if (Math.min(d1, d2) <= 0.115) {
      return [255, 255, 255, 255];
    }
  } else {
    // Paused muted slate gray shield with pause bars
    const grad = Math.max(0, Math.min(1, (ny + 0.85) / 1.75));
    const base = inner ? 130 - grad * 25 : 96 - grad * 20;
    r = Math.round(base);
    g = Math.round(base + 5);
    b = Math.round(base + 14);

    // Two vertical pause bars
    const leftBar = nx >= -0.25 && nx <= -0.08 && ny >= -0.26 && ny <= 0.28;
    const rightBar = nx >= 0.08 && nx <= 0.25 && ny >= -0.26 && ny <= 0.28;
    if (leftBar || rightBar) {
      return [245, 247, 250, 255];
    }
  }

  return [r, g, b, 255];
}

function renderIcon(size, variant) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for smooth edges

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = (x + (sx + 0.5) / samples) / size;
          const py = (y + (sy + 0.5) / samples) / size;
          const nx = px * 2 - 1;
          const ny = py * 2 - 1;
          const [r, g, b, a] = sampleColor(nx, ny, variant);
          rSum += r * (a / 255);
          gSum += g * (a / 255);
          bSum += b * (a / 255);
          aSum += a;
        }
      }

      const count = samples * samples;
      const alpha = aSum / count;
      const idx = (y * size + x) * 4;
      if (alpha > 0) {
        const norm = aSum / 255;
        rgba[idx] = Math.min(255, Math.round(rSum / norm));
        rgba[idx + 1] = Math.min(255, Math.round(gSum / norm));
        rgba[idx + 2] = Math.min(255, Math.round(bSum / norm));
        rgba[idx + 3] = Math.min(255, Math.round(alpha));
      }
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const variant of ['active', 'paused']) {
  for (const size of SIZES) {
    const filename = variant === 'active' ? `icon-${size}.png` : `icon-paused-${size}.png`;
    const png = renderIcon(size, variant);
    fs.writeFileSync(path.join(OUT_DIR, filename), png);
  }
}

console.log(`Generated ${SIZES.length * 2} icons in ${OUT_DIR}`);
