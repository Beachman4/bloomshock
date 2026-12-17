import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './chromium.mjs';

const require = createRequire(import.meta.url);
const source = new URL('../../../packages/art-pipeline/assets/svg/', import.meta.url);
const target = new URL('../public/og/', import.meta.url);
const data = async (path, mime) => 'data:' + mime + ';base64,' + (await readFile(path)).toString('base64');
const font = await data(require.resolve('@fontsource/im-fell-double-pica/files/im-fell-double-pica-latin-400-normal.woff2'), 'font/woff2');
const ui = await data(require.resolve('@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-500-normal.woff2'), 'font/woff2');
const filigree = await data(new URL('architecture/copper_filigree.svg', source), 'image/svg+xml');
const posters = [
  { file: 'home', title: 'Read the storm.<br>Build the chain.', detail: 'Harvest before it shatters.', species: 'stormvein_orchid' },
  { file: 'sos', title: 'Answer<br>the signal.', detail: 'Standing Guard · Conservatory SOS', species: 'red_maw' },
  { file: 'replay', title: 'Strike<br>&amp; Shatter', detail: 'Specimen replay', species: 'blackglass_thistle' },
  { file: 'daily', title: 'The Daily<br>Storm', detail: '30-second Ghost Dare · Unranked practice', species: 'starfruit_titan' },
];

function html(poster, specimen) {
  const { title, detail, file } = poster;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${detail}</title>
  <style>
    @font-face{font-family:Fell;src:url(${font})} @font-face{font-family:Barlow;src:url(${ui})}
    *{box-sizing:border-box}body{margin:0;width:1200px;height:630px;background:#0a0d10;color:#f1eadb;overflow:hidden}
    main{position:absolute;inset:23px;border:1px solid #745a38;padding:62px 52px;background:radial-gradient(ellipse at 84% 54%,#162925,transparent 66%)}
    section{position:relative;z-index:2;width:630px}h1{font:104px/.91 Fell,serif;letter-spacing:-5px;margin:54px 0 24px}
    .brand{display:flex;align-items:center;gap:13px;font:34px Fell,serif}
    .brand i{font:25px Barlow,sans-serif;color:#c89b54}
    p{font:27px Barlow,sans-serif;color:#d9d3c5;margin:0}
    .arch{position:absolute;right:44px;top:34px;width:443px;height:506px;overflow:hidden;border:1px solid #9b7748;border-radius:50% 50% 0 0 / 43% 43% 0 0;background:radial-gradient(ellipse at 50% 58%,#18342e,#0b1717 72%)}
    .arch::after{content:'';position:absolute;inset:9px;border:1px solid #8a7049;border-radius:inherit}
    .arch b{display:block;position:absolute;inset:0;opacity:.55;background:linear-gradient(90deg,transparent 49.8%,#806341 50%,transparent 50.2%),repeating-linear-gradient(90deg,transparent 0 24.7%,#806341 25%,transparent 25.2% 25.5%),repeating-linear-gradient(0deg,transparent 0 24.65%,#806341 25%,transparent 25.2% 25.5%)}
    .arch i{position:absolute;display:block;inset:85px 55px 73px;border:1px dashed #937953;border-radius:50%}
    .specimen{position:absolute;width:528px;height:530px;max-width:none;left:-43px;top:-4px;object-fit:contain}
    .filigree{position:absolute;width:248px;height:56px;bottom:16px;left:97px;opacity:.8}
    .sos .arch{background:radial-gradient(ellipse at 50% 58%,#321e24,#161917 72%)}
    .rule{width:42px;height:1px;background:#c89b54;margin:0 0 18px}
  </style>
  <main class="${file}"><section><div class="brand"><i>◇</i> Bloomshock</div><h1>${title}</h1><div class="rule"></div><p>${detail}</p></section>
    <div class="arch"><b></b><i></i><img class="specimen" src="${specimen}" alt=""><img class="filigree" src="${filigree}" alt=""></div>
  </main></html>`;
}

await mkdir(target, { recursive: true });
const browser = await launchChromium();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  for (const poster of posters) {
    if (process.argv[2] && poster.file !== process.argv[2]) continue;
    const specimen = await data(new URL('flora/' + poster.species + '.svg', source), 'image/svg+xml');
    await page.setContent(html(poster, specimen));
    await page.evaluate(() => document.fonts.ready);
    const path = fileURLToPath(new URL(poster.file + '.png', target));
    await page.screenshot({ path });
    console.log(path);
  }
} finally {
  await browser.close();
}
