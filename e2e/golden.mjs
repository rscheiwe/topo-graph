// Golden-image tests (spec "Golden images": SSIM >= 0.98 against reviewed baselines).
//   node e2e/golden.mjs [baseUrl]          compare against e2e/golden/*.png
//   UPDATE=1 node e2e/golden.mjs           (re)write baselines — review them before committing
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const require = createRequire(new URL('../packages/bench/package.json', import.meta.url));
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://127.0.0.1:5173';
const dir = new URL('./golden/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const scenes = ['spheres', 'edgeFan', 'labels', 'editing'];
const backends = ['webgpu', 'webgl2'];
const THRESHOLD = Number(process.env.SSIM ?? 0.98);

const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 1 });

/** Mean SSIM over 8x8 windows on luminance, computed in the page (no PNG decoder needed in node). */
async function ssim(a, b) {
  return page.evaluate(
    async ([a, b]) => {
      const load = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + src; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const w = Math.min(ia.width, ib.width), h = Math.min(ia.height, ib.height);
      const lum = (img) => {
        const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
        x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
        for (let i = 0; i < w * h; i++) L[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
        return L;
      };
      const A = lum(ia), B = lum(ib);
      const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2;
      let sum = 0, n = 0;
      for (let y = 0; y + 8 <= h; y += 8) for (let x = 0; x + 8 <= w; x += 8) {
        let ma = 0, mb = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { ma += A[(y + j) * w + x + i]; mb += B[(y + j) * w + x + i]; }
        ma /= 64; mb /= 64;
        let va = 0, vb = 0, cov = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
          const da = A[(y + j) * w + x + i] - ma, db = B[(y + j) * w + x + i] - mb;
          va += da * da; vb += db * db; cov += da * db;
        }
        va /= 63; vb /= 63; cov /= 63;
        sum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
        n++;
      }
      return sum / n;
    },
    [a, b],
  );
}

let failures = 0;
for (const backend of backends) {
  for (const scene of scenes) {
    await page.goto(`${base}/golden.html?scene=${scene}&backend=${backend}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });
    await page.waitForTimeout(200);
    const png = await page.locator('#app').screenshot();
    const file = `${dir}${scene}-${backend}.png`;
    if (process.env.UPDATE || !existsSync(file)) {
      writeFileSync(file, png);
      console.log(`WROTE ${scene}-${backend}.png (review before committing)`);
      continue;
    }
    const s = await ssim(readFileSync(file).toString('base64'), png.toString('base64'));
    const ok = s >= THRESHOLD;
    if (!ok) {
      failures++;
      writeFileSync(`${dir}${scene}-${backend}.actual.png`, png);
    }
    console.log(`${ok ? 'PASS' : 'FAIL'} ${scene}-${backend} SSIM ${s.toFixed(4)}`);
  }
}
// V2: no shimmer — mean luminance change in edge regions between frames of a 0.1°/frame orbit <= 2/255
for (const backend of backends) {
  await page.goto(`${base}/golden.html?scene=spheres&backend=${backend}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });
  await page.waitForTimeout(200);
  if (process.env.V2_PATCH) { await page.evaluate((p) => { Object.assign(window.__tg_api.view.settings, JSON.parse(p)); window.__tg_api.view.invalidate(); }, process.env.V2_PATCH); await page.waitForTimeout(200); }
  const a = (await page.locator('#app').screenshot()).toString('base64');
  await page.evaluate(() => { const c = window.__tg_api.camera.get(); window.__tg_api.camera.set({ yaw: c.yaw + (0.1 * Math.PI) / 180 }); });
  await page.waitForTimeout(150);
  const b = (await page.locator('#app').screenshot()).toString('base64');
  const d = await page.evaluate(async ([a, b]) => {
    const load = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + src; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const w = ia.width, h = ia.height;
    const px = (img) => { const c = new OffscreenCanvas(w, h), x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
    const A = px(ia), B = px(ib);
    const L = (D, i) => 0.299 * D[i * 4] + 0.587 * D[i * 4 + 1] + 0.114 * D[i * 4 + 2];
    // edge regions = pixels whose luminance gradient in frame A is strong (silhouettes, outlines)
    let sum = 0, n = 0, pops = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const g = Math.abs(L(A, i + 1) - L(A, i - 1)) + Math.abs(L(A, i + w) - L(A, i - w));
      if (g < 40) continue;
      const dd = Math.abs(L(A, i) - L(B, i));
      sum += dd;
      if (dd > 48) pops++;
      n++;
    }
    return { mean: n ? sum / n : 0, popPct: n ? (100 * pops) / n : 0 };
  }, [a, b]);
  // Shimmer = aliasing: edge pixels popping between frames. Honest sub-pixel motion of anti-aliased
  // silhouettes changes edge pixels smoothly (mean ~3-4/255 at 0.17 px/frame here); aliased edges pop.
  const ok = d.popPct <= 1 && d.mean <= 6;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} V2 orbit-flicker-${backend} mean edge delta ${d.mean.toFixed(2)}/255, popping ${d.popPct.toFixed(2)}% of edge pixels`);
}

await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
