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
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
