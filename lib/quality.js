'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { titleCost } = require('./flow');
const { videoFile } = require('./video');

function qualityHistory(runtime) {
  const rows = [];
  const dir = path.join(runtime.stateDir, 'snapshots');
  if (fs.existsSync(dir)) {
    const name = fs.readdirSync(dir).filter(f => /^\d{8}T\d{4}\.json$/.test(f)).sort().at(-1);
    if (name) rows.push(...JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')).notes);
  }
  if (fs.existsSync(runtime.recordFile)) {
    for (const line of fs.readFileSync(runtime.recordFile,'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record?.profile === runtime.profile && record?.title && ['create','edit'].includes(record.mode)) rows.push(record);
      } catch { /* 跳过不完整的单条日志 */ }
    }
  }
  return rows.map(({title,noteId,userId,mode,submissionStatus,verificationStatus}) =>
    ({title,noteId,userId,mode,submissionStatus,verificationStatus}));
}

const normal = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
function similarTitles(title, history) {
  const key = normal(title);
  if (!key) return [];
  const pairs = s => {
    const chars = [...s];
    return new Set(chars.slice(1).map((c,i) => chars[i]+c));
  };
  const a = pairs(key), matches = new Map();
  for (const row of history) {
    const bKey = normal(row.title);
    if (!bKey || matches.has(bKey)) continue;
    const b = pairs(bKey);
    const score = key === bKey ? 1 : 2*[...a].filter(x => b.has(x)).length/(a.size+b.size);
    if (score >= 0.75) matches.set(bKey,{ title:row.title, noteId:row.noteId || null, exact:key===bKey, score:+score.toFixed(3) });
  }
  return [...matches.values()].sort((x,y)=>y.score-x.score).slice(0,5);
}

function facts(text, label, warnings) {
  const values = new Map();
  const put = (unit,value) => {
    if (!values.has(unit)) values.set(unit,new Set());
    values.get(unit).add(value);
  };
  // 仅比较可明确识别的完整日期、带单位的数值，不推测无单位数字的含义。
  const rest = text.normalize('NFKC').replace(/(\d{4})(?:年|[-./])(\d{1,2})(?:月|[-./])(\d{1,2})日?/g, (m,y,mo,d) => {
    const day = new Date(Date.UTC(+y,+mo-1,+d)).toISOString().slice(0,10);
    if (day !== [y,mo.padStart(2,'0'),d.padStart(2,'0')].join('-')) warnings.push(label + '含无效日期 ' + m);
    else put('日期',day);
    return ' ';
  });
  for (const [,n,u] of rest.matchAll(/([+-]?\d+(?:\.\d+)?)\s*(万元|元|%|折|小时|分钟|公里|千米|天|次|人|岁|毫升|公斤|千克|克)/g))
    put(u,String(Number(n)));
  return values;
}

function compareFacts(a,b,label,warnings) {
  for (const [unit,left] of a) {
    const right = b.get(unit);
    if (right && ![...left].some(n=>right.has(n)))
      warnings.push(label + (unit === '日期' ? '日期不同' : '数值不同，单位为' + unit) +
        '（' + [...left].join('、') + ' / ' + [...right].join('、') + '），请核对场景');
  }
}

// 常见图片直接读文件头，不执行外部程序，不按扩展名猜宽高。
function dimensions(b) {
  if (b.length < 24) return null;
  if (b.toString('hex',0,8)==='89504e470d0a1a0a' && b.toString('ascii',12,16)==='IHDR')
    return [b.readUInt32BE(16),b.readUInt32BE(20)];
  if (/^GIF8[79]a/.test(b.toString('ascii',0,6))) return [b.readUInt16LE(6),b.readUInt16LE(8)];
  if (b.toString('ascii',8,12)==='WEBP' && b.length >= 30) {
    const tag = b.toString('ascii',12,16);
    if (tag === 'VP8X') return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)];
    if (tag === 'VP8 ') return [b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383];
    if (tag === 'VP8L') return [1+(b.readUInt16LE(21)&16383),1+((b.readUInt32LE(21)>>>14)&16383)];
  }
  if (b.readUInt16BE(0) === 0xffd8) {
    for (let i=2;i+8<b.length && b[i]===255;) {
      if (b[i+1]===255) { i++; continue; }
      const marker = b[i+1], size = b.readUInt16BE(i+2);
      if (marker===0xda || size<2) break;
      if (marker>=0xc0 && marker<=0xcf && ![0xc4,0xc8,0xcc].includes(marker))
        return [b.readUInt16BE(i+7), b.readUInt16BE(i+5)];
      i += 2+size;
    }
  }
  return null;
}

function coverFrame(w,h) {
  const width = Math.min(w,h*3/4), height = Math.min(h,w*4/3);
  return { left:(w-width)/2, top:(h-height)/2, width, height, cropPct:+((1-width*height/(w*h))*100).toFixed(1) };
}

function previewCover(input,file) {
  if (path.extname(file).toLowerCase() !== '.png') throw new Error('--preview 使用新的 PNG 文件名');
  const r = spawnSync('ffmpeg',['-v','error','-f','image2pipe','-i','pipe:0','-vf',
    'scale=240:320:force_original_aspect_ratio=increase,crop=240:320,setsar=1','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],
    {input,timeout:15000});
  if (r.status !== 0 || !r.stdout?.length) throw new Error('首图预览失败，请检查图片和本机 FFmpeg');
  fs.writeFileSync(file,r.stdout,{flag:'wx',mode:0o600});
  return path.resolve(file);
}

function recognize(input,frame) {
  const r = spawnSync('tesseract',['stdin','stdout','-l','chi_sim+eng','--psm','11','tsv'],
    {input,encoding:'utf8',timeout:20000});
  if (r.status !== 0) return null;
  const lines = new Map();
  let clipped = false, tiny = false;
  for (const row of r.stdout.split('\n')) {
    const c = row.split('\t');
    if (c[0] !== '5' || +c[10]<50 || !c[11]?.trim()) continue;
    const key = c.slice(1,5).join('/');
    lines.set(key,(lines.get(key)||'')+c[11]);
    if (!frame) continue;
    const [x,y,w,h] = c.slice(6,10).map(Number);
    if (x<frame.left || y<frame.top || x+w>frame.left+frame.width || y+h>frame.top+frame.height) clipped=true;
    if (h*320/frame.height<10) tiny=true;
  }
  return {text:[...lines.values()].join('\n'),clipped,tiny};
}

async function inspectQuality({title='',content='',images=[],topics=[],video,history=[],ocr=false,preview}={}) {
  const blockers = [], warnings = [], media = [];
  const result = { blockers,warnings, titleCost:titleCost(title), bodyChars:[...content].length,
    similarTitles:similarTitles(title,history), media };
  if (result.titleCost>20) blockers.push('标题计数 '+result.titleCost+'，超过 20 字');
  if (/[\r\n]/.test(title)) blockers.push('标题含换行，无法原样写入单行标题框');
  if (content.trim() && content.trim().length<10) warnings.push('正文不足 10 字符，需核对发布页正文长度');
  if (result.similarTitles.length) warnings.push('历史记录中有相同或相似标题，请核对是否重复发布');
  const copy = title+'\n'+content;
  if (/(?:^\s*(?:#{1,6}\s|\x60{3}|>\s)|\*\*[^*]+\*\*|!?\[[^\]]*\]\([^)]+\))/m.test(copy)) warnings.push('文案可能残留 Markdown 标记');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b\ufffd]/.test(copy)) warnings.push('文案含控制符、零宽空格或替换字符');
  for (const [wrong,right] of Object.entries({'因该':'应该','一如继往':'一如既往','再接再励':'再接再厉','迫不急待':'迫不及待','自已':'自己'}))
    if (copy.includes(wrong)) warnings.push('疑似错字「'+wrong+'」，请核对是否为「'+right+'」');
  const paragraphs = content.split(/\n\s*\n/).map(t=>t.replace(/\s+/g,'').trim()).filter(Boolean);
  if (new Set(paragraphs).size !== paragraphs.length) warnings.push('正文有重复段落');
  const tags = topics.map(t=>normal(t));
  if (tags.length !== new Set(tags).size) warnings.push('存在重复话题');
  if (topics.some(t=>!t.trim() || /[#＃\r\n]/.test(t))) warnings.push('话题建议只填写词名，去掉井号、换行或空项');
  const headline = facts(title,'标题',warnings), body = facts(content,'正文',warnings);
  compareFacts(headline,body,'标题与正文',warnings);
  if (video && images.length) blockers.push('视频与图片不可混用');
  if (video) {
    try { result.video = videoFile(video); } catch { blockers.push('视频须为支持格式的非空本地文件'); }
  }
  if (!images.length && !video) warnings.push('仅做文案检查，新建笔记还需素材');
  if (images.length>18) blockers.push('图片数量超过 18 张');
  const seen = new Map();
  let previous, unavailable = false;
  for (const [i,file] of images.entries()) {
    const index = i+1, label = '第 '+index+' 张图';
    const row = { index, name:path.basename(file.split('?')[0]) };
    media.push(row);
    if (/^https?:\/\//i.test(file)) { warnings.push(label+'为远程地址，离线未检查'); continue; }
    let input;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || !stat.size || stat.size>32*1024*1024) throw new Error();
      input = fs.readFileSync(file);
    } catch { blockers.push(label+'不可读、为空或大于 32 MB'); continue; }
    const hash = createHash('sha256').update(input).digest('hex');
    if (seen.has(hash)) warnings.push(label+'与第 '+seen.get(hash)+' 张文件内容相同');
    else seen.set(hash,index);
    const seq = row.name.match(/^(\d+)/);
    if (seq && previous!==undefined && +seq[1]<previous) warnings.push(label+'文件编号倒序，保留原顺序');
    previous = seq ? +seq[1] : undefined;
    const [width,height] = dimensions(input)||[];
    if (!width || !height) warnings.push(label+'无法识别尺寸，需人工检查格式');
    else {
      Object.assign(row,{width,height,ratio:+(width/height).toFixed(3)});
      if (Math.min(width,height)<720) warnings.push(label+'短边不足 720 像素，请检查清晰度');
      if (i===0) {
        row.coverFrame = coverFrame(width,height);
        if (row.coverFrame.cropPct>10) warnings.push('首图按 3:4 居中预览约裁去 '+row.coverFrame.cropPct+'% 面积，请检查边缘');
      } else if (media[0].ratio && Math.abs(row.ratio/media[0].ratio-1)>0.05) warnings.push(label+'与首图比例不同，请检查裁切');
    }
    if (i===0 && preview) result.preview = previewCover(input,preview);
    if (ocr && !unavailable) {
      const read = recognize(input,row.coverFrame);
      if (!read) { warnings.push('OCR 未完成，请核对图片和 Tesseract 中英文语言包，余图未识别'); unavailable=true; continue; }
      row.ocr = read;
      if (!read.text) warnings.push(label+'未识别到可靠文字');
      if (read.clipped) warnings.push('首图有文字可能被 3:4 居中裁切');
      if (read.tiny) warnings.push('首图缩略后可能有小于 10 像素的文字');
      const found = facts(read.text,label,warnings);
      compareFacts(found,headline,label+'与标题',warnings);
      compareFacts(found,body,label+'与正文',warnings);
    }
  }
  if (preview && !result.preview) warnings.push('首图未提供或不可读，未生成预览');
  return {ok:blockers.length===0,...result};
}

module.exports = { inspectQuality, qualityHistory, dimensions };
