import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import ffmpegStatic from 'ffmpeg-static';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(projectDir, '..');

const targetUrl = process.argv[2] || process.env.DEMO_URL || 'http://127.0.0.1:5179/';
const outputMp4 = path.resolve(process.argv[3] || path.join(workspaceRoot, 'web_demo.mp4'));
const width = Number(process.env.DEMO_WIDTH || 1920);
const height = Number(process.env.DEMO_HEIGHT || 1080);

function resolveFfmpeg() {
  const pathCheck = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (pathCheck.status === 0) return 'ffmpeg';

  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) {
    return ffmpegStatic;
  }

  const capcutFfmpeg = 'C:\\Users\\ADM\\AppData\\Local\\CapCut\\Apps\\8.0.1.3366\\ffmpeg.exe';
  if (fs.existsSync(capcutFfmpeg)) {
    return capcutFfmpeg;
  }

  throw new Error('Khong tim thay ffmpeg co ho tro H.264/MP4 tren may');
}

function pickVideoCodecArgs(ffmpegBin) {
  const encOut = execFileSync(ffmpegBin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (/\blibx264\b/.test(encOut)) {
    return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20'];
  }
  if (/\bh264_nvenc\b/.test(encOut)) {
    return ['-c:v', 'h264_nvenc', '-b:v', '8M', '-maxrate', '10M', '-bufsize', '16M'];
  }
  if (/\bh264_mf\b/.test(encOut)) {
    return ['-c:v', 'h264_mf', '-b:v', '8M', '-maxrate', '10M'];
  }
  if (/\bh264_qsv\b/.test(encOut)) {
    return ['-c:v', 'h264_qsv', '-b:v', '8M'];
  }
  if (/\bh264_amf\b/.test(encOut)) {
    return ['-c:v', 'h264_amf', '-b:v', '8M'];
  }
  return ['-c:v', 'mpeg4', '-q:v', '3'];
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mujoco-web-demo-'));
  console.log(`Target URL : ${targetUrl}`);
  console.log(`Resolution : ${width}x${height} @ 30fps`);
  console.log(`Output MP4 : ${outputMp4}`);

  const browser = await chromium.launch({
    headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist'],
  });

  const context = await browser.newContext({
    viewport: { width, height },
    recordVideo: {
      dir: tmpDir,
      size: { width, height },
    },
  });

  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(err.message);
  });

  let videoPath = '';
  try {
    console.log('1. Dang mo trang va cho #status-dot[data-state="running"]...');
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#status-dot[data-state="running"]', { timeout: 60000 });

    console.log('2. Xe DFG dang bam line muot (5s)...');
    await page.waitForTimeout(5000);

    console.log('3. Nhan #btn-nudge-left (3s)...');
    await page.click('#btn-nudge-left');
    await page.waitForTimeout(3000);

    console.log('4. Nhan #btn-nudge-right (3s)...');
    await page.click('#btn-nudge-right');
    await page.waitForTimeout(3000);

    console.log('5. Mo tab #rtab-code (3s)...');
    await page.click('#rtab-code');
    await page.waitForTimeout(3000);

    console.log('6. Mo hop thoai #btn-kit-cta (3s)...');
    await page.click('#btn-kit-cta');
    await page.waitForSelector('#kit-modal:not(.is-hidden)', { timeout: 5000 });
    await page.waitForTimeout(3000);

    const video = page.video();
    await context.close();
    videoPath = (await video?.path()) || '';
  } finally {
    await browser.close();
  }

  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error('Khong tim thay file .webm duoc quay tu Playwright');
  }

  const ffmpegBin = resolveFfmpeg();
  const codecArgs = pickVideoCodecArgs(ffmpegBin);
  console.log(`7. Dang chuyen doi ${path.basename(videoPath)} -> ${outputMp4} (${codecArgs.join(' ')})...`);
  execFileSync(
    ffmpegBin,
    [
      '-y',
      '-i',
      videoPath,
      '-r',
      '30',
      ...codecArgs,
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outputMp4,
    ],
    { stdio: 'inherit' },
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
  const sizeMb = (fs.statSync(outputMp4).size / (1024 * 1024)).toFixed(2);
  console.log(`DONE! Da luu ${outputMp4} (${sizeMb} MB). Console errors: ${consoleErrors.length}`);
  if (consoleErrors.length > 0) {
    console.warn('Console errors:', consoleErrors);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
