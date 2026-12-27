import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(projectDir, '..');

const video1Path = path.join(workspaceRoot, 'video_1.mp4');
const video2Path = path.join(workspaceRoot, 'video_2.mp4');
const webDemoPath = path.join(workspaceRoot, 'web_demo.mp4');
const voiceCleanPath = path.join(workspaceRoot, 'voice_clean.wav');
const bgmPath = path.join(workspaceRoot, 'bgm.mp3');
const outputPath = path.join(workspaceRoot, 'pitch_submit.mp4');

function roundedBoxPath(w, h, r) {
  return [
    `m ${r} 0`,
    `l ${w - r} 0`,
    `b ${w} 0 ${w} 0 ${w} ${r}`,
    `l ${w} ${h - r}`,
    `b ${w} ${h} ${w} ${h} ${w - r} ${h}`,
    `l ${r} ${h}`,
    `b 0 ${h} 0 ${h} 0 ${h - r}`,
    `l 0 ${r}`,
    `b 0 0 0 0 ${r} 0`,
  ].join(' ');
}

function buildAssContent() {
  // 9:16 1080x1920 TikTok/Reels/Shorts Safe Zone:
  // - Bottom Safe Zone: Sub at Alignment=2, MarginV=450 (y ~ 1360..1470), MarginL=90, MarginR=140, FontSize=56, Outline=3
  // - Top Safe Zone: Title cards at y=260, horizontally centered (x >= 100, right margin >= 100)
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,Arial,56,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1.5,2,90,140,450,1
Style: CardText,Arial,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,8,0,0,0,1
Style: HeroText,Arial,50,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: BoxShape,Arial,20,&H38101216,&H38101216,&H40383C46,&H00000000,0,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const cards = [
    // 00:00 - 00:05: "Ngô Viết Lãm — SV Tự Động Hóa" (top safe zone y=260, centered, margins >= 100px)
    `Dialogue: 1,0:00:00.00,0:00:05.00,BoxShape,,0,0,0,,{\\an7\\pos(170,260)\\fad(200,250)\\p1}${roundedBoxPath(740, 86, 18)}{\\p0}`,
    `Dialogue: 2,0:00:00.00,0:00:05.00,CardText,,0,0,0,,{\\an5\\pos(540,303)\\fad(200,250)}Ngô Viết Lãm — SV Tự Động Hóa`,

    // 00:19 - 00:30: "LineSim — Web Mô Phỏng 3D" (top safe zone y=260, centered, margins >= 100px)
    `Dialogue: 1,0:00:19.00,0:00:30.00,BoxShape,,0,0,0,,{\\an7\\pos(100,260)\\1c&H28101216&\\3c&H30D36917&\\bord2.5\\fad(250,250)\\p1}${roundedBoxPath(880, 108, 20)}{\\p0}`,
    `Dialogue: 2,0:00:19.00,0:00:30.00,HeroText,,0,0,0,,{\\an5\\pos(540,314)\\fad(250,250)}LineSim — Web Mô Phỏng 3D`,

    // 00:41.50 - 00:47.00: 3 gach dau dong dung $500 (top safe zone y=260, centered, left/right >= 100px)
    `Dialogue: 1,0:00:41.50,0:00:47.00,BoxShape,,0,0,0,,{\\an7\\pos(110,260)\\1c&H34101216&\\3c&H4087B859&\\bord2.5\\fad(220,220)\\p1}${roundedBoxPath(860, 224, 20)}{\\p0}`,
    `Dialogue: 2,0:00:41.50,0:00:47.00,CardText,,0,0,0,,{\\an8\\pos(540,282)\\fs36\\fad(220,220)}Nếu thắng $500:\\N• Tặng 5 kit random cho người vote\\N• Hoàn thiện tính năng web\\N• Làm lô đầu tiên bán thử`,

    // 00:47.00 - 00:52.65 (5.65s cuoi): Vote CTA (top safe zone y=260, centered, left/right >= 100px)
    `Dialogue: 1,0:00:47.00,0:00:52.65,BoxShape,,0,0,0,,{\\an7\\pos(100,260)\\1c&H24101216&\\3c&H2000B4FF&\\bord3\\fad(220,200)\\p1}${roundedBoxPath(880, 138, 22)}{\\p0}`,
    `Dialogue: 2,0:00:47.00,0:00:52.65,CardText,,0,0,0,,{\\an5\\pos(540,329)\\fs38\\fad(220,200)}{\\1c&H0066D9FF&}Vote cho LineSim (31/12 – 04/01)\\N{\\1c&H00FFFFFF&}tại Tab Cộng đồng YouTube @DanhStartup {\\1c&H0066D9FF&}↓`,
  ];

  // Max 2 short lines (<= ~28 chars/line) inside 850px safe text area (MarginL=90, MarginR=140)
  const subs = [
    ['0:00:00.00', '0:00:01.65', 'Chào Danh và mọi người,'],
    ['0:00:01.65', '0:00:03.70', 'mình là Ngô Viết Lãm,\\Nsinh viên Tự động hóa.'],
    ['0:00:03.70', '0:00:08.55', 'Nếu mọi người\\Nmới tập chơi robot,'],
    ['0:00:08.55', '0:00:13.25', 'chắc sẽ giống như mình,\\Nrất thích mày mò hàn linh kiện,'],
    ['0:00:13.25', '0:00:18.60', 'nhưng bên cạnh đó luôn lo\\Nviệc cháy mạch, sợ làm sai.'],
    ['0:00:18.60', '0:00:24.30', 'Đó là lý do mình tạo LineSim,\\Nweb mô phỏng 3D thuật toán,'],
    ['0:00:24.30', '0:00:28.80', 'tha hồ thử nghiệm,\\Nvọc vạch và thử sai thoải mái.'],
    ['0:00:29.10', '0:00:35.90', 'Khi mọi thứ đã tốt rồi, bạn tự tin\\Nsở hữu kit bán ngay trên web.'],
    ['0:00:36.10', '0:00:41.75', 'Web miễn phí để mọi người học,\\Ncòn mình kiếm tiền bán kit thật.'],
    ['0:00:41.75', '0:00:47.50', 'Nếu thắng giải 500 đô, mình hứa\\Ntặng 5 kit random cho bạn đã vote,'],
    ['0:00:47.50', '0:00:51.00', 'hoàn thiện tính năng của web\\Nvà làm lô đầu tiên bán thử.'],
    ['0:00:51.00', '0:00:52.60', 'Cảm ơn mọi người!'],
  ].map(([s, e, text]) => `Dialogue: 3,${s},${e},Sub,,0,0,0,,${text}`);

  return header + cards.join('\n') + '\n' + subs.join('\n') + '\n';
}

function escapeFfmpegPath(p) {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:');
}

function ensureVoiceClean() {
  if (fs.existsSync(voiceCleanPath)) {
    console.log(`voice_clean.wav: Su dung file co san (${voiceCleanPath})`);
    return false;
  }
  console.log('voice_clean.wav khong co san -> Loc on + chuan hoa tu video_1.mp4...');
  execFileSync(
    ffmpegStatic,
    [
      '-y',
      '-i',
      video1Path,
      '-vn',
      '-af',
      'highpass=f=80,afftdn=nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      voiceCleanPath,
    ],
    { stdio: 'inherit' },
  );
  return true;
}

function main() {
  if (!fs.existsSync(video1Path)) throw new Error(`Thieu file goc: ${video1Path}`);
  if (!fs.existsSync(webDemoPath)) throw new Error(`Thieu file B-roll web: ${webDemoPath}`);
  if (!fs.existsSync(video2Path)) throw new Error(`Thieu file B-roll xe that: ${video2Path}`);

  const generatedVoice = ensureVoiceClean();
  const hasBgm = fs.existsSync(bgmPath);

  console.log(`video_1.mp4    : ${video1Path} -> 1080x1920 (increase+crop)`);
  console.log(`web_demo.mp4   : ${webDemoPath} -> 1080px wide centered + blurred bg (00:19-00:31)`);
  console.log(`video_2.mp4    : ${video2Path} -> 00:10-00:16, 1080x1920 (00:31-00:37)`);
  console.log(`voice_clean.wav: ${voiceCleanPath} (${generatedVoice ? 'loc tu video_1.mp4' : 'file upload co san'})`);
  console.log(`bgm.mp3        : ${hasBgm ? bgmPath : 'Khong co'}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch-submit-safe-'));
  const assPath = path.join(tmpDir, 'pitch_safezone.ass');
  fs.writeFileSync(assPath, buildAssContent(), 'utf8');
  const assEscaped = escapeFfmpegPath(assPath);

  const inputs = ['-i', video1Path, '-i', webDemoPath, '-i', video2Path, '-i', voiceCleanPath];
  const voiceIdx = 3;
  let bgmIdx = -1;
  if (hasBgm) {
    bgmIdx = 4;
    inputs.push('-stream_loop', '-1', '-i', bgmPath);
  }

  const filters = [
    // Base face video -> 1080x1920 no distortion
    '[0:v]fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p[base]',

    // web_demo.mp4 (00:19-00:31): 16:9 scaled to exact 1080px width (no horizontal crop), centered over blurred bg
    '[1:v]trim=start=2.5:end=24.5,setpts=0.545454*(PTS-STARTPTS),fps=30,split=2[dbg_in][dfg_in]',
    '[dbg_in]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,gblur=sigma=32,eq=brightness=-0.42:saturation=0.75[dbg]',
    '[dfg_in]scale=1080:-2,setsar=1[dfg]',
    '[dbg][dfg]overlay=0:(H-h)/2,setpts=PTS+19.0/TB[broll1]',
    "[base][broll1]overlay=0:0:enable='between(t,19,31)':eof_action=pass[v1]",

    // Real robot clip video_2.mp4 (00:10-00:16 -> 00:31-00:37): 1080x1920 no distortion, audio muted
    '[2:v]trim=start=10:end=16,setpts=PTS-STARTPTS+31.0/TB,fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p[broll2]',
    "[v1][broll2]overlay=0:0:enable='between(t,31,37)':eof_action=pass[v2]",

    // Safe Zone titles & subtitles burned on top of all overlays
    `[v2]ass='${assEscaped}',format=yuv420p[vout]`,
  ];

  if (hasBgm) {
    filters.push(
      `[${voiceIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[voice]`,
      `[${bgmIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:52.71,asetpts=PTS-STARTPTS,volume=0.06,afade=t=out:st=50.71:d=2[bgm]`,
      '[voice][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]',
    );
  } else {
    filters.push(`[${voiceIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[aout]`);
  }

  const args = [
    '-y',
    ...inputs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '19',
    '-r',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-shortest',
    '-movflags',
    '+faststart',
    outputPath,
  ];

  console.log('Dang render pitch_submit.mp4 (1080x1920 Safe Zone)...');
  execFileSync(ffmpegStatic, args, { stdio: 'inherit' });
  fs.rmSync(tmpDir, { recursive: true, force: true });

  const sizeMb = (fs.statSync(outputPath).size / (1024 * 1024)).toFixed(2);
  console.log(`DONE! Xuat thanh cong ${outputPath} (${sizeMb} MB).`);
}

main();
