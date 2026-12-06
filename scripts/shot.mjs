// Usage: node scripts/shot.mjs <url> <out.png> [waitMs] [actions-json]
// Loads a page in Chrome (WebGPU enabled), prints console output, saves a screenshot.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../packages/bench/package.json', import.meta.url));
const { chromium } = require('playwright');
const [url, out = 'shot.png', wait = '4000', actions = '[]'] = process.argv.slice(2);
const browser = await chromium.launch({
  channel: 'chrome',
  headless: process.env.HEADED ? false : true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
page.on('console', (m) => console.log(`[${m.type()}]`, m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url);
await page.waitForTimeout(Number(wait));
for (const a of JSON.parse(actions)) {
  if (a.move) await page.mouse.move(a.move[0], a.move[1], { steps: a.steps ?? 1 });
  if (a.down) await page.mouse.down({ button: a.down });
  if (a.up) await page.mouse.up({ button: a.up });
  if (a.click) await page.mouse.click(a.click[0], a.click[1], a.opts ?? {});
  if (a.dblclick) await page.mouse.dblclick(a.dblclick[0], a.dblclick[1]);
  if (a.key) await page.keyboard.press(a.key);
  if (a.keydown) await page.keyboard.down(a.keydown);
  if (a.keyup) await page.keyboard.up(a.keyup);
  if (a.wheel) await page.mouse.wheel(0, a.wheel);
  if (a.eval) console.log('[eval]', JSON.stringify(await page.evaluate(a.eval)));
  if (a.shot) await page.screenshot({ path: a.shot });
  await page.waitForTimeout(a.wait ?? 150);
}
await page.screenshot({ path: out });
await browser.close();
