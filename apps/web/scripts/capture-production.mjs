import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchChromium } from './chromium.mjs';

const [base = 'http://127.0.0.1:4196', output] = process.argv.slice(2);
if (!output) throw new Error('Pass a screenshot output directory after the preview URL.');
const stamp = Date.now();
const day = Math.floor(stamp / 86_400_000);
await mkdir(output, { recursive: true });
const browser = await launchChromium();

try {
  for (const [width, height] of [[390, 844], [1280, 900], [360, 740]]) {
    const mobile = width < 500;
    const capture = width !== 360;
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
    const cdp = mobile ? await page.context().newCDPSession(page) : undefined;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', event => {
      if (event.type() === 'error' && /Content Security Policy/i.test(event.text())) errors.push(event.text());
    });
    const shot = async (name, fullPage = false) => {
      if (!capture && name !== 'daily-placement' && name !== 'daily-decision') return;
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map(img => img.decode().catch(() => {})));
      });
      const path = join(output, width + 'x' + height + '-' + name + '.png');
      await page.screenshot({ path, fullPage, animations: 'disabled' });
      console.log(path);
    };
    if (capture) for (const [name, route] of [
      ['home', '/'], ['sos-armed', '/s/demo-armed'], ['sos-live', '/s/demo-live'],
      ['sos-saved', '/s/demo-saved'], ['sos-raided', '/s/demo-raided'], ['sos-expired', '/s/demo-expired'],
      ['sos-unreachable', '/s/abc123'],
      ['replay-sample', '/r/sample'],
    ]) {
      await page.goto(base + route);
      await page.locator('h1').waitFor();
      if (name === 'sos-unreachable') {
        await page.getByText('This is a demonstration.').waitFor();
        await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
        if (await page.getByText(/Aster/).count()) throw new Error('Offline SOS uses a sample defender name');
      }
      if (name.startsWith('sos-') && await page.locator('.demo-notice').evaluate(el => parseFloat(getComputedStyle(el).paddingTop)) < 6) {
        throw new Error('SOS notice is missing top padding');
      }
      await shot(name);
      if (name === 'sos-armed' && cdp) {
        const target = await page.getByRole('button', { name: /Arm Standing Guard/ }).boundingBox();
        const touch = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
        await page.getByText('Standing Guard is armed.', { exact: false }).waitFor();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        console.log('Touch hold armed the guard at ' + width + 'px');
      }
    }

    await page.clock.install({ time: stamp });
    await page.goto(base + '/d/' + day);
    await page.getByRole('button', { name: 'Start practice' }).waitFor();
    await shot('daily-start');
    await page.getByRole('button', { name: 'Start practice' }).click();
    for (const [index, cell] of [1, 2, 3, 4, 5, 8, 9, 12].entries()) {
      await page.getByRole('button', { name: 'Rainspoon ' + (index + 1), exact: true }).click();
      await page.getByRole('button', { name: 'Bed ' + cell + ', empty', exact: true }).click();
    }
    const titan = await page.getByRole('button', { name: 'Titan 1' }).boundingBox();
    const bed = await page.getByRole('button', { name: 'Bed 6, empty' }).boundingBox();
    const from = { x: titan.x + titan.width / 2, y: titan.y + titan.height / 2 };
    const to = { x: bed.x + bed.width / 2, y: bed.y + bed.height / 2 };
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
    }
    await page.getByRole('button', { name: 'Bed 6, Titan' }).waitFor();
    console.log('Dragged Titan onto four cells at ' + width + 'px');
    const checkMobileLayout = async phase => {
      if (!mobile) return;
      const layout = await page.evaluate(() => ({
        height: document.documentElement.scrollHeight,
        bed: document.querySelector('.board-cell').getBoundingClientRect().height,
        forecast: parseFloat(getComputedStyle(document.querySelector('.forecast td')).fontSize),
      }));
      if (layout.height > height || layout.bed <= 46 || layout.forecast <= 13.1) {
        throw new Error(phase + ' layout at ' + width + 'x' + height + ': ' + JSON.stringify(layout));
      }
      console.log(phase + ' at ' + width + 'x' + height + ': ' + JSON.stringify(layout));
    };
    await checkMobileLayout('Placement');
    await shot('daily-placement');
    await page.clock.fastForward(30_000);
    await page.getByRole('heading', { name: /Storm 1 ·/ }).waitFor();
    const area = await page.locator('.decision-grid').boundingBox();
    if (!area || area.y + area.height > height) throw new Error('Decision controls extend below the viewport at width ' + width + ' (bottom ' + (area && area.y + area.height) + ')');
    if (await page.locator('.decision-cell').count() !== 9) throw new Error('Expected nine decision controls');
    await checkMobileLayout('Decision');
    console.log('Decision controls fit at ' + width + 'px (bottom ' + Math.round(area.y + area.height) + ' of ' + height + ')');
    await page.getByRole('group', { name: 'Bed 1', exact: true }).getByRole('button', { name: 'Harvest' }).click();
    await shot('daily-decision');
    const scoringWorker = page.waitForEvent('worker', { predicate: worker => worker.url().includes('score.worker') });
    await page.clock.fastForward(60_000);
    await scoringWorker;
    await page.getByText('Decision Score', { exact: true }).waitFor();
    await shot('daily-result');
    if (errors.length) throw new Error(errors.join('\n'));
    await page.close();
  }
} finally {
  await browser.close();
}
