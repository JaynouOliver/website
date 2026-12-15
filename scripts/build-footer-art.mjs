// Turns a photo into an ink-print "engraving" used as the footer illustration.
//   node scripts/build-footer-art.mjs <photo> [out=public/footer-ink.png] [width=2200] [fade=top|bottom|both][,sides][,sea]
// Output is a PNG whose alpha channel is the ink (no colour). The site paints
// it with CSS mask-image, so the ink takes the theme colour (blue on light,
// pale on dark) and the paper is the page background itself.
import fs from "fs";
import sharp from "sharp";

const [src, out = "public/footer-ink.png", wArg = "2200", fadeArg = "top"] = process.argv.slice(2);
if (!src) {
  console.error("usage: node scripts/build-footer-art.mjs <photo> [out] [width]");
  process.exit(1);
}
const W = +wArg;
const fades = fadeArg.split(",");

// 1. Greyscale with local contrast so details survive the line screen.
const { data, info } = await sharp(src)
  .resize({ width: W })
  .greyscale()
  .clahe({ width: 64, height: 64, maxSlope: 3 })
  .sharpen({ sigma: 1.2 })
  .raw()
  .toBuffer({ resolveWithObject: true });
const { width, height } = info;

// 2. Sky mask: walk down each column from the top and mark pixels as sky
//    until something that isn't sky-coloured (bright or bluish, low detail)
//    shows up. Those pixels become plain paper, like an illustrated sky.
const { data: rgb } = await sharp(src).resize({ width: W }).removeAlpha().blur(3).raw().toBuffer({ resolveWithObject: true });
const sky = new Uint8Array(width * height);
const isSky = (i) => {
  const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
  const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return l > 0.72 || (b - r > 18 && l > 0.5);
};
for (let x = 0; x < width; x++) {
  let miss = 0;
  for (let y = 0; y < height; y++) {
    const i = y * width + x;
    if (isSky(i)) { sky[i] = 1; miss = 0; }
    else if (++miss > 2) break; // a few non-sky pixels in a row: we hit the scene
  }
}

// "sea": open water sits behind the towers, so the column scan above stops at
// cranes and at the horizon. Instead, blank every pixel above the rooftops
// that is water- or haze-coloured AND smooth: a glass tower can match the
// water's colour, but a facade has a window grid and water is flat. Then close
// the thin gap the horizon leaves, and drop small specks left floating.
// The numbers are tuned on the Barcelona photo; retune them for a new one.
if (fades.includes("sea")) {
  const ROOFLINE = 0.735; // rooftops start here (fraction of height)
  const HORIZON_GAP = 20; // px: bridge unblanked gaps up to this tall, above mid-height
  const MAX_VARIANCE = 28; // luminance variance below this is "smooth"
  const MIN_ISLAND = 260; // px: detached ink areas smaller than this are specks
  const isWater = (i) => {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return (l > 0.58 && Math.max(r, g, b) - Math.min(r, g, b) < 45) || (b >= r && l > 0.3);
  };
  const { data: sharpLum } = await sharp(src).resize({ width: W }).removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  const R = 4; // texture window radius
  const sum = new Float64Array((width + 1) * (height + 1)), sq = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = sharpLum[y * width + x], i = (y + 1) * (width + 1) + x + 1;
    sum[i] = v + sum[i - 1] + sum[i - width - 1] - sum[i - width - 2];
    sq[i] = v * v + sq[i - 1] + sq[i - width - 1] - sq[i - width - 2];
  }
  const smooth = (x, y) => {
    const x0 = Math.max(0, x - R), x1 = Math.min(width, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(height, y + R + 1);
    const n = (x1 - x0) * (y1 - y0), at = (xx, yy) => yy * (width + 1) + xx;
    const m = (sum[at(x1, y1)] - sum[at(x0, y1)] - sum[at(x1, y0)] + sum[at(x0, y0)]) / n;
    const v = (sq[at(x1, y1)] - sq[at(x0, y1)] - sq[at(x1, y0)] + sq[at(x0, y0)]) / n - m * m;
    return v < MAX_VARIANCE;
  };
  const floor = Math.round(height * ROOFLINE);
  for (let y = 0; y < floor; y++) for (let x = 0; x < width; x++) if ((isSky(y * width + x) || isWater(y * width + x)) && smooth(x, y)) sky[y * width + x] = 1;
  for (let x = 0; x < width; x++) {
    let last = -1;
    for (let y = 0; y < Math.round(height * 0.5); y++) {
      if (!sky[y * width + x]) continue;
      if (last >= 0 && y - last > 1 && y - last <= HORIZON_GAP) for (let k = last + 1; k < y; k++) sky[k * width + x] = 1;
      last = y;
    }
  }
  // Specks: unblanked islands above the rooftops that touch nothing else.
  const seen = new Uint8Array(width * floor);
  const stack = [];
  for (let start = 0; start < width * floor; start++) {
    if (sky[start] || seen[start]) continue;
    const island = [];
    let grounded = false;
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const i = stack.pop();
      island.push(i);
      const x = i % width, y = (i - x) / width;
      if (y === floor - 1) grounded = true; // reaches the city below
      for (const n of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < floor - 1 ? i + width : -1]) {
        if (n >= 0 && !sky[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    if (!grounded && island.length < MIN_ISLAND) for (const i of island) sky[i] = 1;
  }
}

// 3. Line screen: darkness is compared against a diagonal hatch pattern, so
//    dark areas get dense lines and mid-tones get thin ones, like an etching.
const PERIOD = 4.2; // px between hatch lines
const alpha = Buffer.alloc(width * height);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = y * width + x;
    const lum = data[i] / 255;
    // 0 = paper, 1 = full ink; bright regions fall away entirely.
    let dark = sky[i] ? 0 : Math.min(1, Math.max(0, (0.8 - lum) / 0.6));
    // Two hatch directions: the second only kicks in for deep shadows.
    const h1 = (((x + y) % PERIOD) + PERIOD) % PERIOD / PERIOD; // 0..1 sawtooth
    const h2 = (((x - y) % PERIOD) + PERIOD) % PERIOD / PERIOD;
    const line1 = Math.abs(h1 - 0.5) * 2; // 0 at line centre, 1 between lines
    const line2 = Math.abs(h2 - 0.5) * 2;
    let ink = line1 < dark ? 1 : 0;
    if (dark > 0.6 && line2 < (dark - 0.6) * 2.2) ink = 1;
    // Soft edge so lines don't alias when the image is scaled.
    const edge = Math.min(1, Math.max(0, (dark - line1) * 3 + 0.5));
    alpha[i] = Math.round(255 * Math.max(ink * 0.9, edge * dark));
  }
}

// 4. Fade the edges so the scene grows out of the page: the top for the
//    footer (it sits on the page bottom), the bottom for the header.
if (fades.includes("top") || fades.includes("both")) {
  const fade = Math.round(height * 0.28);
  for (let y = 0; y < fade; y++) {
    const k = (y / fade) ** 1.6;
    for (let x = 0; x < width; x++) alpha[y * width + x] = Math.round(alpha[y * width + x] * k);
  }
}
if (fades.includes("bottom") || fades.includes("both")) {
  const fade = Math.round(height * 0.22);
  for (let y = 0; y < fade; y++) {
    const k = (y / fade) ** 1.4;
    const row = height - 1 - y;
    for (let x = 0; x < width; x++) alpha[row * width + x] = Math.round(alpha[row * width + x] * k);
  }
}

// Optional soft left/right edges, for art that doesn't span the full width.
if (fades.includes("sides")) {
  const fade = Math.round(width * 0.07);
  for (let x = 0; x < fade; x++) {
    const k = (x / fade) ** 1.3;
    for (let y = 0; y < height; y++) {
      alpha[y * width + x] = Math.round(alpha[y * width + x] * k);
      alpha[y * width + width - 1 - x] = Math.round(alpha[y * width + width - 1 - x] * k);
    }
  }
}

const black = Buffer.alloc(width * height * 4);
for (let i = 0; i < width * height; i++) black[i * 4 + 3] = alpha[i];
await sharp(black, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9, palette: true, colours: 64 }).toFile(out);
console.log(out, width + "x" + height, fs.statSync(out).size, "bytes");
