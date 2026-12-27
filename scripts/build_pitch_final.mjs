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
const webDemoPath = path.join(workspaceRoot, 'web_demo.mp4');
const realRobotPath = path.join(workspaceRoot, 'real_robot.mp4');
const outputPath = path.join(workspaceRoot, 'pitch_final.mp4');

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
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,Arial,33,&H00FFFFFF,&H00FFFFFF,&H58080808,&H58080808,-1,0,0,0,100,100,0,0,3,9,0,2,36,36,92,1
Style: CardText,Arial,28,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: HeroText,Arial,37,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: BoxShape,Arial,20,&H26101216,&H26101216,&H40383C46,&H00000000,0,0,0,0,100,100,0,0,1,1.5,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const cards = [
    // 00:00 - 00:05: "Ngô Viết Lãm — SV Tự Động Hóa" (góc dưới)
    `Dialogue: 1,0:00:00.00,0:00:05.00,BoxShape,,0,0,0,,{\\an7\\pos(36,940)\\fad(200,250)\\p1}${roundedBoxPath(540, 66, 14)}{\\p0}`,
    `Dialogue: 2,0:00:00.00,0:00:05.00,CardText,,0,0,0,,{\\an7\\pos(56,957)\\fad(200,250)}Ngô Viết Lãm — SV Tự Động Hóa`,

    // 00:19 - 00:30: "LineSim — Web Mô Phỏng 3D" (phía trên màn hình, cỡ lớn)
    `Dialogue: 1,0:00:19.00,0:00:30.00,BoxShape,,0,0,0,,{\\an7\\pos(45,170)\\1c&H20101216&\\3c&H30D36917&\\bord2\\fad(250,250)\\p1}${roundedBoxPath(630, 84, 16)}{\\p0}`,
    `Dialogue: 2,0:00:19.00,0:00:30.00,HeroText,,0,0,0,,{\\an5\\pos(360,212)\\fad(250,250)}LineSim — Web Mô Phỏng 3D`,

    // 00:42 - 00:52: "Nếu thắng $500:\n• Tặng 5 kit random cho người vote\n• Hoàn thiện tính năng web\n• Làm lô đầu tiên bán thử"
    `Dialogue: 1,0:00:42.00,0:00:52.20,BoxShape,,0,0,0,,{\\an7\\pos(36,805)\\1c&H20101216&\\3c&H4087B859&\\bord1.8\\fad(250,250)\\p1}${roundedBoxPath(590, 172, 16)}{\\p0}`,
    `Dialogue: 2,0:00:42.00,0:00:52.20,CardText,,0,0,0,,{\\an7\\pos(56,823)\\fs26\\fad(250,250)}Nếu thắng $500:\\N• Tặng 5 kit random cho người vote\\N• Hoàn thiện tính năng web\\N• Làm lô đầu tiên bán thử`,
  ];

  const subs = [
    ['0:00:00.00', '0:00:01.65', 'Chào Danh và mọi người,'],
    ['0:00:01.65', '0:00:03.70', 'mình là Ngô Viết Lãm,\\Nsinh viên Tự động hóa.'],
    ['0:00:03.70', '0:00:08.55', 'Nếu mọi người mới tập chơi robot,'],
    ['0:00:08.55', '0:00:13.25', 'chắc sẽ giống như mình,\\Nrất thích cảm giác tự mày mò hàn linh kiện,'],
    ['0:00:13.25', '0:00:18.60', 'nhưng mà bên cạnh đó luôn lo lắng\\Nviệc cháy mạch, sợ làm sai.'],
    ['0:00:18.60', '0:00:24.30', 'Đó là lý do mình tạo ra LineSim,\\Nweb mô phỏng 3D trực quan hóa thuật toán,'],
    ['0:00:24.30', '0:00:28.80', 'tha hồ thử nghiệm,\\Nvọc vạch và thử sai thoải mái.'],
    ['0:00:29.10', '0:00:35.90', 'Khi mọi thứ đã tốt rồi, bạn có thể tự tin\\Nsở hữu bộ kit bán ngay trên web của mình.'],
    ['0:00:36.10', '0:00:41.75', 'Web miễn phí để mọi người vào học,\\Ncòn mình kiếm tiền từ bán bộ kit thật.'],
    ['0:00:41.75', '0:00:47.50', 'Nếu chiến thắng giải 500 đô, mình hứa\\Nsẽ làm 5 bộ tặng random cho bạn đã vote,'],
    ['0:00:47.50', '0:00:51.00', 'hoàn thiện các tính năng của web\\Nvà làm lô đầu tiên bán thử.'],
    ['0:00:51.00', '0:00:52.60', 'Cảm ơn mọi người!'],
  ].map(([s, e, text]) => `Dialogue: 3,${s},${e},Sub,,0,0,0,,${text}`);

  return header + cards.join('\n') + '\n' + subs.join('\n') + '\n';
}

function escapeFfmpegPath(p) {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:');
}

function main() {
  if (!fs.existsSync(video1Path)) {
    throw new Error(`Thieu file goc: ${video1Path}`);
  }
  if (!fs.existsSync(webDemoPath)) {
    throw new Error(`Thieu file B-roll: ${webDemoPath}`);
  }
  const hasRealRobot = fs.existsSync(realRobotPath);
  console.log(`video_1.mp4   : ${video1Path}`);
  console.log(`web_demo.mp4  : ${webDemoPath}`);
  console.log(`real_robot.mp4: ${hasRealRobot ? realRobotPath : 'Khong co (giu nguyen hinh video_1.mp4)'}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch-edit-'));
  const assPath = path.join(tmpDir, 'pitch_overlays.ass');
  fs.writeFileSync(assPath, buildAssContent(), 'utf8');

  const assEscaped = escapeFfmpegPath(assPath);
  const inputs = ['-i', video1Path, '-i', webDemoPath];
  if (hasRealRobot) {
    inputs.push('-i', realRobotPath);
  }

  // Filtergraph:
  // - [0:a] highpass 80Hz + afftdn + loudnorm
  // - [1:v] trimmed 2.5s..24.5s sped up cleanly to 12.0s (00:19..00:31), full 16:9 UI over blurred backdrop
  // - optional [2:v] 00:31..00:37
  // - ASS subtitles + rounded dark title cards burned on top
  const filters = [
    '[0:a]highpass=f=80,afftdn=nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11[aout]',
    '[0:v]fps=30,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,format=yuv420p[base]',
    '[1:v]trim=start=2.5:end=24.5,setpts=0.545454*(PTS-STARTPTS),fps=30,split=2[dbg_in][dfg_in]',
    '[dbg_in]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,gblur=sigma=28,eq=brightness=-0.38:saturation=0.75[dbg]',
    '[dfg_in]scale=716:403,pad=720:407:2:2:color=#1769d3[dfg]',
    '[dbg][dfg]overlay=0:415,setpts=PTS+19.0/TB[broll1]',
    '[base][broll1]overlay=0:0:enable=\'between(t,19,31)\':eof_action=pass[v1]',
  ];

  let lastVideoLabel = 'v1';
  if (hasRealRobot) {
    filters.push(
      '[2:v]trim=start=0:end=6,setpts=PTS-STARTPTS+31.0/TB,fps=30,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1[broll2]',
      `[${lastVideoLabel}][broll2]overlay=0:0:enable='between(t,31,37)':eof_action=pass[v2]`,
    );
    lastVideoLabel = 'v2';
  }

  filters.push(`[${lastVideoLabel}]ass='${assEscaped}',format=yuv420p[vout]`);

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
    '44100',
    '-movflags',
    '+faststart',
    outputPath,
  ];

  console.log('Dang render pitch_final.mp4 bang FFmpeg...');
  execFileSync(ffmpegStatic, args, { stdio: 'inherit' });
  fs.rmSync(tmpDir, { recursive: true, force: true });

  const sizeMb = (fs.statSync(outputPath).size / (1024 * 1024)).toFixed(2);
  console.log(`DONE! Xuat thanh cong ${outputPath} (${sizeMb} MB).`);
}

main();
