const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawnSync } = require('child_process');
const cheerio = require('cheerio');
const { pathToFileURL } = require('url');

const DEFAULTS = {
  input: 'class1.html',
  outDir: 'dist',
  width: 1920,
  height: 1080,
  fps: 30,
  crossfade: 0.5,
  minSeconds: 4,
  wordsPerMinute: 150,
  charsPerSecond: 12,
  voice: 'alloy',
  ttsModel: 'gpt-4o-mini-tts',
  pauseSeconds: 0.25,
};

function parseArgs(argv) {
  const args = { ...DEFAULTS, noTts: false, vendor: false, ffmpeg: null, ffprobe: null };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input') args.input = argv[++i];
    else if (arg === '--outdir') args.outDir = argv[++i];
    else if (arg === '--width') args.width = Number(argv[++i]);
    else if (arg === '--height') args.height = Number(argv[++i]);
    else if (arg === '--fps') args.fps = Number(argv[++i]);
    else if (arg === '--crossfade') args.crossfade = Number(argv[++i]);
    else if (arg === '--min-seconds') args.minSeconds = Number(argv[++i]);
    else if (arg === '--words-per-minute') args.wordsPerMinute = Number(argv[++i]);
    else if (arg === '--chars-per-second') args.charsPerSecond = Number(argv[++i]);
    else if (arg === '--voice') args.voice = argv[++i];
    else if (arg === '--tts-model') args.ttsModel = argv[++i];
    else if (arg === '--pause-seconds') args.pauseSeconds = Number(argv[++i]);
    else if (arg === '--no-tts') args.noTts = true;
    else if (arg === '--vendor') args.vendor = true;
    else if (arg === '--ffmpeg') args.ffmpeg = argv[++i];
    else if (arg === '--ffprobe') args.ffprobe = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    }
  }
  return args;
}

function printUsage() {
  console.log(`make-video options:
  --input <path>          Input HTML (default: ${DEFAULTS.input})
  --outdir <path>         Output directory (default: ${DEFAULTS.outDir})
  --width <px>            Video width (default: ${DEFAULTS.width})
  --height <px>           Video height (default: ${DEFAULTS.height})
  --fps <n>               Frames per second (default: ${DEFAULTS.fps})
  --crossfade <sec>       Crossfade duration (default: ${DEFAULTS.crossfade})
  --min-seconds <sec>     Minimum slide length (default: ${DEFAULTS.minSeconds})
  --pause-seconds <sec>   Extra pause added to TTS (default: ${DEFAULTS.pauseSeconds})
  --words-per-minute <n>  Narration speed for spaced text (default: ${DEFAULTS.wordsPerMinute})
  --chars-per-second <n>  Narration speed for no-space text (default: ${DEFAULTS.charsPerSecond})
  --voice <name>          OpenAI TTS voice (default: ${DEFAULTS.voice})
  --tts-model <model>     OpenAI TTS model (default: ${DEFAULTS.ttsModel})
  --no-tts                Force silence even if OPENAI_API_KEY is set
  --vendor                Download MathJax + fonts into vendor/
  --ffmpeg <path>         Path to ffmpeg.exe
  --ffprobe <path>        Path to ffprobe.exe
  --help                  Show this help
`);
}

function normalizeText(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function escapeHtml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function uniqueStrings(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (!value) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed: ${cmd} ${args.join(' ')}`);
  }
}

function resolveBinary(explicitPath, fallbackPath) {
  if (explicitPath) return explicitPath;
  if (fallbackPath && fs.existsSync(fallbackPath)) return fallbackPath;
  return null;
}

function binaryOk(cmd) {
  const result = spawnSync(cmd, ['-version'], { stdio: 'ignore' });
  return result.status === 0;
}

function findPlaywrightFfmpeg() {
  const base = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null;
  if (!base || !fs.existsSync(base)) return null;
  const entries = fs.readdirSync(base, { withFileTypes: true });
  const ffmpegDir = entries.find((entry) => entry.isDirectory() && entry.name.startsWith('ffmpeg-'));
  if (!ffmpegDir) return null;
  const candidate = path.join(base, ffmpegDir.name, 'ffmpeg-win64.exe');
  if (fs.existsSync(candidate)) return candidate;
  return null;
}

function checkDependencies(options) {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (Number.isNaN(nodeMajor) || nodeMajor < 18) {
    throw new Error('Node.js 18+ is required.');
  }

  let playwright;
  try {
    playwright = require('playwright');
  } catch (err) {
    throw new Error('Playwright not found. Run: npm.cmd install');
  }

  const chromiumPath = playwright.chromium.executablePath();
  if (!fs.existsSync(chromiumPath)) {
    throw new Error('Chromium not installed. Run: npx.cmd playwright install chromium');
  }

  const ffmpegFallback = path.join('tools', 'ffmpeg', 'ffmpeg.exe');
  const ffprobeFallback = path.join('tools', 'ffmpeg', 'ffprobe.exe');
  const ffmpegPlaywright = findPlaywrightFfmpeg();
  const ffmpegPath =
    resolveBinary(options.ffmpeg, ffmpegFallback) ||
    ffmpegPlaywright ||
    'ffmpeg';
  const ffprobePath = resolveBinary(options.ffprobe, ffprobeFallback) || (binaryOk('ffprobe') ? 'ffprobe' : null);
  if (!binaryOk(ffmpegPath)) {
    throw new Error('ffmpeg not found. Install ffmpeg or place tools/ffmpeg/ffmpeg.exe.');
  }

  const mathjaxPath = path.join('vendor', 'mathjax', 'tex-svg.js');
  const fontsPath = path.join('vendor', 'fonts', 'fonts.css');
  if (!fs.existsSync(mathjaxPath) || !fs.existsSync(fontsPath)) {
    throw new Error('Vendor assets missing. Run: npm run make-video -- --vendor');
  }

  return { playwright, ffmpegPath, ffprobePath };
}

async function downloadFile(url, outPath) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  await fsp.writeFile(outPath, buffer);
}

async function vendorAssets() {
  ensureDir(path.join('vendor', 'mathjax'));
  ensureDir(path.join('vendor', 'fonts'));

  const mathjaxUrl = 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js';
  const mathjaxPath = path.join('vendor', 'mathjax', 'tex-svg.js');
  if (!fs.existsSync(mathjaxPath)) {
    console.log(`Downloading MathJax: ${mathjaxUrl}`);
    await downloadFile(mathjaxUrl, mathjaxPath);
  }

  const fontsCssUrl = 'https://fonts.googleapis.com/css2?family=Cabin:wght@500&family=Noto+Sans+JP:wght@400;500;700&display=swap';
  console.log(`Downloading fonts CSS: ${fontsCssUrl}`);
  const cssResponse = await fetch(fontsCssUrl);
  if (!cssResponse.ok) throw new Error(`Failed to download fonts CSS: ${cssResponse.status}`);
  let cssText = await cssResponse.text();

  const urlRegex = /url\((https:\/\/fonts\.gstatic\.com[^)]+)\)/g;
  const downloads = [];
  cssText = cssText.replace(urlRegex, (match, fontUrl) => {
    const filename = path.basename(new URL(fontUrl).pathname);
    const dest = path.join('vendor', 'fonts', filename);
    if (!fs.existsSync(dest)) {
      downloads.push({ fontUrl, dest });
    }
    return `url("./${filename}")`;
  });

  for (const job of downloads) {
    console.log(`Downloading font: ${job.fontUrl}`);
    await downloadFile(job.fontUrl, job.dest);
  }

  const fontsCssPath = path.join('vendor', 'fonts', 'fonts.css');
  await fsp.writeFile(fontsCssPath, cssText, 'utf8');
}

function estimateDurationSeconds(text, options) {
  const normalized = normalizeText(text);
  if (!normalized) return options.minSeconds;
  if (normalized.includes(' ')) {
    const words = normalized.split(' ').length;
    return (words / options.wordsPerMinute) * 60;
  }
  const chars = normalized.replace(/\s+/g, '').length;
  return chars / options.charsPerSecond;
}

function buildScriptForSection(section) {
  const parts = [section.title, ...section.h3s, ...section.paragraphs, ...section.listItems];
  return parts.map(normalizeText).filter(Boolean).join('\n');
}

async function parseLecture(htmlPath) {
  const html = await fsp.readFile(htmlPath, 'utf8');
  const $ = cheerio.load(html);

  const title = normalizeText($('h1').first().text());
  const hero = $('header.hero');
  const subtitle = normalizeText(hero.find('p').first().text());
  const label = normalizeText(hero.find('.hero-label').first().text());

  const sections = [];
  const h2Nodes = $('h2').toArray();
  h2Nodes.forEach((node, idx) => {
    const $node = $(node);
    const contentNodes = idx < h2Nodes.length - 1 ? $node.nextUntil('h2') : $node.nextAll();
    const fragment = $('<div></div>').append($node.clone()).append(contentNodes.clone());
    const $$ = cheerio.load(fragment.html() || '');

    const sectionTitle = normalizeText($$('h2').first().text());
    const h3s = uniqueStrings($$('h3, h4').map((_, el) => normalizeText($$(el).text())).get());
    const paragraphs = uniqueStrings($$('p').map((_, el) => normalizeText($$(el).text())).get());
    const listItems = uniqueStrings($$('li').map((_, el) => normalizeText($$(el).text())).get());

    const figures = [];
    $$('div.figure').each((_, el) => {
      figures.push($$.html(el));
    });
    $$('img').each((_, el) => {
      if ($$(el).closest('div.figure').length === 0) figures.push($$.html(el));
    });
    $$('svg').each((_, el) => {
      if ($$(el).closest('div.figure').length === 0) figures.push($$.html(el));
    });

    sections.push({
      title: sectionTitle,
      h3s,
      paragraphs,
      listItems,
      figures,
      script: '',
    });
  });

  for (const section of sections) {
    section.script = buildScriptForSection(section);
  }

  return { title, subtitle, label, sections };
}

function buildSlides(lecture) {
  const slides = [];
  slides.push({
    kind: 'title',
    title: lecture.title,
    subtitle: lecture.subtitle,
    label: lecture.label || 'Lecture',
    bullets: [],
    paragraphs: [],
    figures: [],
    script: normalizeText([lecture.label, lecture.title, lecture.subtitle].filter(Boolean).join('. ')),
  });

  lecture.sections.forEach((section) => {
    const bullets = uniqueStrings([...section.h3s, ...section.listItems]).slice(0, 6);
    const paragraphs = section.paragraphs.slice(0, 2);
    slides.push({
      kind: 'section',
      title: section.title,
      subtitle: '',
      label: lecture.label || '',
      bullets,
      paragraphs,
      figures: section.figures,
      script: section.script,
    });
  });

  slides.push({
    kind: 'outro',
    title: 'End of Lecture',
    subtitle: 'Thanks for watching.',
    label: lecture.label || '',
    bullets: [],
    paragraphs: [],
    figures: [],
    script: 'End of lecture. Thanks for watching.',
  });

  return slides;
}

function slideCss() {
  return `
:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --ink: #0f172a;
  --muted: #475569;
  --accent: #1d4ed8;
  --accent-soft: rgba(29, 78, 216, 0.12);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: "Noto Sans JP", "Cabin", "Hiragino Sans", "Meiryo", sans-serif;
  background: var(--bg);
  color: var(--ink);
  width: 100vw;
  height: 100vh;
}
.slide {
  width: 100%;
  height: 100%;
  padding: 72px 96px;
  display: flex;
  flex-direction: column;
  gap: 32px;
  background: var(--bg);
}
.slide-card {
  flex: 1;
  background: var(--surface);
  border-radius: 40px;
  padding: 64px 72px;
  box-shadow: 0 32px 60px -40px rgba(15, 23, 42, 0.45);
  display: flex;
  flex-direction: column;
  gap: 32px;
}
.kicker {
  font-family: "Cabin", sans-serif;
  font-size: 20px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--accent);
  background: var(--accent-soft);
  padding: 8px 18px;
  border-radius: 999px;
  width: fit-content;
}
h1, h2 {
  margin: 0;
  color: var(--accent);
}
h1 { font-size: 54px; }
h2 { font-size: 42px; }
.subtitle {
  font-size: 26px;
  color: var(--muted);
  max-width: 900px;
  line-height: 1.5;
}
.content {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 36px;
  flex: 1;
  min-height: 0;
}
.content.no-visuals {
  grid-template-columns: 1fr;
}
.text p {
  margin: 0 0 16px;
  font-size: 26px;
  line-height: 1.6;
  color: var(--muted);
}
.text ul {
  margin: 0;
  padding-left: 24px;
  display: grid;
  gap: 10px;
  font-size: 26px;
  color: var(--ink);
}
.visuals {
  display: grid;
  gap: 18px;
  align-content: start;
}
.visuals img, .visuals svg {
  width: 100%;
  height: auto;
  max-height: 420px;
  object-fit: contain;
}
.visuals .figure {
  padding: 18px;
  border-radius: 24px;
  background: #f1f5f9;
  border: 1px solid rgba(148, 163, 184, 0.35);
}
.visuals .figure-caption {
  font-size: 16px;
  color: var(--muted);
  margin-top: 10px;
  text-align: center;
}
.title-slide .slide-card,
.outro-slide .slide-card {
  justify-content: center;
  align-items: center;
  text-align: center;
}
.title-slide h1 {
  font-size: 64px;
}
.outro-slide h1 {
  font-size: 56px;
}
`;
}

function buildSlideHtml(slide, assets) {
  const fontsUrl = assets.fontsUrl;
  const mathjaxUrl = assets.mathjaxUrl;
  const css = slideCss();
  const isTitle = slide.kind === 'title';
  const isOutro = slide.kind === 'outro';
  const bodyClass = isTitle ? 'title-slide' : isOutro ? 'outro-slide' : 'section-slide';

  const paragraphs = slide.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');
  const bullets = slide.bullets.length
    ? `<ul>${slide.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
    : '';
  const visuals = slide.figures.map((html) => html).join('\n');
  const visualsClass = visuals ? 'content' : 'content no-visuals';

  const subtitle = slide.subtitle ? `<p class="subtitle">${escapeHtml(slide.subtitle)}</p>` : '';
  const kicker = slide.label ? `<div class="kicker">${escapeHtml(slide.label)}</div>` : '';
  const headingTag = isTitle || isOutro ? 'h1' : 'h2';

  return `<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${fontsUrl}" />
    <style>${css}</style>
    <script>
      window.MathJax = {
        tex: { inlineMath: [['$', '$'], ['\\\\(', '\\\\)']], displayMath: [['$$', '$$'], ['\\\\[', '\\\\]']] },
        svg: { fontCache: 'global' }
      };
    </script>
    <script src="${mathjaxUrl}"></script>
  </head>
  <body class="${bodyClass}">
    <div class="slide">
      <div class="slide-card">
        ${kicker}
        <${headingTag}>${escapeHtml(slide.title)}</${headingTag}>
        ${subtitle}
        ${isTitle || isOutro ? '' : `
        <div class="${visualsClass}">
          <div class="text">
            ${paragraphs}
            ${bullets}
          </div>
          ${visuals ? `<div class="visuals">${visuals}</div>` : ''}
        </div>`}
      </div>
    </div>
  </body>
</html>`;
}

async function writeSlides(slides, slideDir, assets) {
  ensureDir(slideDir);
  const htmlPaths = [];
  for (let i = 0; i < slides.length; i += 1) {
    const filename = `slide_${String(i).padStart(3, '0')}.html`;
    const filePath = path.join(slideDir, filename);
    const html = buildSlideHtml(slides[i], assets);
    await fsp.writeFile(filePath, html, 'utf8');
    htmlPaths.push(filePath);
  }
  return htmlPaths;
}

async function renderSlides(slideHtmlPaths, pngDir, options, playwright) {
  ensureDir(pngDir);
  const browser = await playwright.chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: options.width, height: options.height } });
  const pngPaths = [];
  for (let i = 0; i < slideHtmlPaths.length; i += 1) {
    const htmlPath = slideHtmlPaths[i];
    const fileUrl = pathToFileURL(path.resolve(htmlPath)).href;
    await page.goto(fileUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => document.fonts && document.fonts.status === 'loaded');
    await page.evaluate(async () => {
      if (window.MathJax && window.MathJax.typesetPromise) {
        await window.MathJax.typesetPromise();
      }
    });
    await page.waitForTimeout(100);
    const pngPath = path.join(pngDir, `slide_${String(i).padStart(3, '0')}.png`);
    await page.screenshot({ path: pngPath });
    pngPaths.push(pngPath);
  }
  await browser.close();
  return pngPaths;
}

function wavInfo(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(44);
  fs.readSync(fd, header, 0, 44, 0);
  fs.closeSync(fd);
  const riff = header.toString('ascii', 0, 4);
  const wave = header.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new Error(`Invalid WAV header in ${filePath}`);
  }
  const sampleRate = header.readUInt32LE(24);
  const byteRate = header.readUInt32LE(28);
  const blockAlign = header.readUInt16LE(32);
  const stats = fs.statSync(filePath);
  let dataSize = header.readUInt32LE(40);
  if (dataSize === 0xffffffff || dataSize === 0 || dataSize > stats.size) {
    const computed = Math.max(0, stats.size - 44);
    dataSize = Math.min(computed, 0xffffffff);
  }
  const duration = byteRate ? dataSize / byteRate : 0;
  return { sampleRate, byteRate, dataSize, duration, blockAlign, fileSize: stats.size };
}

function writeSilentWav(filePath, durationSeconds, sampleRate = 48000, channels = 1) {
  const numSamples = Math.ceil(durationSeconds * sampleRate);
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  fs.writeFileSync(filePath, buffer);
}

function padWavSilence(filePath, padSeconds) {
  if (padSeconds <= 0) return;
  const info = wavInfo(filePath);
  const extraSamples = Math.ceil(padSeconds * info.sampleRate);
  const extraBytes = extraSamples * info.blockAlign;
  if (info.dataSize + extraBytes > 0xffffffff) {
    console.warn(`Skipping WAV padding (too large): ${filePath}`);
    return;
  }
  const fd = fs.openSync(filePath, 'r+');
  const extra = Buffer.alloc(extraBytes);
  fs.writeSync(fd, extra, 0, extraBytes, 44 + info.dataSize);
  const newDataSize = info.dataSize + extraBytes;
  const newRiffSize = 36 + newDataSize;
  const header = Buffer.alloc(8);
  header.writeUInt32LE(newRiffSize, 0);
  header.writeUInt32LE(newDataSize, 4);
  fs.writeSync(fd, header, 0, 4, 4);
  fs.writeSync(fd, header, 4, 4, 40);
  fs.closeSync(fd);
}

async function synthesizeTts(slideText, outPath, options) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return false;
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: options.ttsModel,
      voice: options.voice,
      input: slideText,
      response_format: 'wav',
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI TTS failed: ${response.status} ${detail}`);
  }
  const audioBuffer = Buffer.from(await response.arrayBuffer());
  await fsp.writeFile(outPath, audioBuffer);
  return true;
}

async function generateAudio(slides, audioDir, scriptDir, options) {
  ensureDir(audioDir);
  ensureDir(scriptDir);
  const durations = [];
  const audioPaths = [];
  for (let i = 0; i < slides.length; i += 1) {
    const slide = slides[i];
    const scriptPath = path.join(scriptDir, `slide_${String(i).padStart(3, '0')}.txt`);
    await fsp.writeFile(scriptPath, slide.script || '', 'utf8');

    const audioPath = path.join(audioDir, `slide_${String(i).padStart(3, '0')}.wav`);
    let usedTts = false;
    if (!options.noTts && process.env.OPENAI_API_KEY) {
      usedTts = await synthesizeTts(slide.script, audioPath, options);
    }
    if (!usedTts) {
      const estimate = estimateDurationSeconds(slide.script, options);
      const target = Math.max(estimate, options.minSeconds);
      writeSilentWav(audioPath, target);
    }

    const info = wavInfo(audioPath);
    let targetDuration = Math.max(info.duration + options.pauseSeconds, options.minSeconds);
    if (targetDuration > info.duration + 0.01) {
      padWavSilence(audioPath, targetDuration - info.duration);
    }
    const finalInfo = wavInfo(audioPath);
    durations.push(finalInfo.duration);
    audioPaths.push(audioPath);
  }
  return { durations, audioPaths };
}

function formatTimestamp(seconds, withMillis) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  const whole = Math.floor(secs);
  const millis = Math.round((secs - whole) * 1000);
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  if (withMillis) {
    return `${pad(hours)}:${pad(minutes)}:${pad(whole)}.${pad(millis, 3)}`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(whole)}`;
}

function wrapCaptionText(text) {
  const normalized = normalizeText(text);
  if (!normalized) return '';
  if (!normalized.includes(' ')) {
    const chunk = 28;
    const parts = [];
    for (let i = 0; i < normalized.length; i += chunk) {
      parts.push(normalized.slice(i, i + chunk));
    }
    return parts.join('\n');
  }
  const words = normalized.split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    if ((line + ' ' + word).trim().length > 60) {
      lines.push(line.trim());
      line = word;
    } else {
      line = `${line} ${word}`.trim();
    }
  }
  if (line) lines.push(line.trim());
  return lines.join('\n');
}

async function writeCaptions(slides, durations, outPath, options) {
  let timeline = 0;
  const parts = ['WEBVTT', ''];
  for (let i = 0; i < slides.length; i += 1) {
    const start = timeline;
    const end = timeline + durations[i];
    const captionText = wrapCaptionText(slides[i].script || slides[i].title);
    if (captionText) {
      parts.push(`${formatTimestamp(start, true)} --> ${formatTimestamp(end, true)}`);
      parts.push(captionText);
      parts.push('');
    }
    timeline += durations[i] - options.crossfade;
  }
  await fsp.writeFile(outPath, parts.join('\n'), 'utf8');
}

async function writeChapters(slides, durations, outPath, options) {
  let timeline = 0;
  const lines = [];
  for (let i = 0; i < slides.length; i += 1) {
    const title = slides[i].kind === 'title' ? 'Intro' : slides[i].kind === 'outro' ? 'Outro' : slides[i].title;
    lines.push(`${formatTimestamp(timeline, false)} ${title}`);
    timeline += durations[i] - options.crossfade;
  }
  await fsp.writeFile(outPath, lines.join('\n'), 'utf8');
}

async function assembleVideo(pngPaths, audioPaths, durations, outputPath, options, ffmpegPath) {
  const args = ['-y'];
  pngPaths.forEach((png, i) => {
    args.push('-loop', '1', '-t', durations[i].toFixed(3), '-i', png);
  });
  audioPaths.forEach((audio) => {
    args.push('-i', audio);
  });

  const filters = [];
  for (let i = 0; i < pngPaths.length; i += 1) {
    filters.push(`[${i}:v]scale=${options.width}:${options.height},format=rgba,fps=${options.fps},setsar=1[v${i}]`);
  }

  const audioOffset = pngPaths.length;
  for (let i = 0; i < audioPaths.length; i += 1) {
    filters.push(`[${audioOffset + i}:a]aresample=48000,asetpts=N/SR/TB[a${i}]`);
  }

  let vLabel = 'v0';
  for (let i = 1; i < pngPaths.length; i += 1) {
    const offset = durations.slice(0, i).reduce((sum, v) => sum + v, 0) - options.crossfade * i;
    const out = `vxf${i}`;
    filters.push(`[${vLabel}][v${i}]xfade=transition=fade:duration=${options.crossfade}:offset=${offset.toFixed(3)}[${out}]`);
    vLabel = out;
  }

  let aLabel = 'a0';
  for (let i = 1; i < audioPaths.length; i += 1) {
    const out = `axf${i}`;
    filters.push(`[${aLabel}][a${i}]acrossfade=d=${options.crossfade}:c1=tri:c2=tri[${out}]`);
    aLabel = out;
  }

  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    `[${vLabel}]`,
    '-map',
    `[${aLabel}]`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(options.fps),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    outputPath
  );

  runCommand(ffmpegPath, args);
}

function ffprobeCheck(ffprobePath, ffmpegPath, filePath) {
  if (ffprobePath && binaryOk(ffprobePath)) {
    runCommand(ffprobePath, ['-hide_banner', '-show_streams', '-of', 'json', filePath]);
    return;
  }
  runCommand(ffmpegPath, ['-v', 'error', '-i', filePath, '-f', 'null', '-']);
}

async function main() {
  const options = parseArgs(process.argv);
  if (options.vendor) {
    await vendorAssets();
    console.log('Vendor assets downloaded.');
    return;
  }

  const { playwright, ffmpegPath, ffprobePath } = checkDependencies(options);
  const lecture = await parseLecture(options.input);
  const slides = buildSlides(lecture);

  const outDir = options.outDir;
  const slideDir = path.join(outDir, 'slides');
  const pngDir = path.join(outDir, 'frames');
  const audioDir = path.join(outDir, 'audio');
  const scriptDir = path.join(outDir, 'scripts');
  ensureDir(outDir);

  const assets = {
    fontsUrl: pathToFileURL(path.resolve('vendor', 'fonts', 'fonts.css')).href,
    mathjaxUrl: pathToFileURL(path.resolve('vendor', 'mathjax', 'tex-svg.js')).href,
  };

  const slideHtmlPaths = await writeSlides(slides, slideDir, assets);
  const pngPaths = await renderSlides(slideHtmlPaths, pngDir, options, playwright);
  const { durations, audioPaths } = await generateAudio(slides, audioDir, scriptDir, options);

  const outputVideo = path.join(outDir, 'class1.mp4');
  await assembleVideo(pngPaths, audioPaths, durations, outputVideo, options, ffmpegPath);

  await writeCaptions(slides, durations, path.join(outDir, 'class1.vtt'), options);
  await writeChapters(slides, durations, path.join(outDir, 'chapters.txt'), options);
  ffprobeCheck(ffprobePath, ffmpegPath, outputVideo);

  console.log(`Video written to ${outputVideo}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
