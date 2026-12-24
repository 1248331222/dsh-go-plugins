// 小米/红米 HyperOS 线刷包解析：优先读 flash-all，再从 images 目录兜底映射。
import { basename, join } from 'node:path';

const FILE_PART = {
  'boot.img': 'boot',
  'init_boot.img': 'init_boot',
  'recovery.img': 'recovery',
  'vendor_boot.img': 'vendor_boot',
  'dtbo.img': 'dtbo',
  'vbmeta.img': 'vbmeta',
  'vbmeta_system.img': 'vbmeta_system',
  'vbmeta_vendor.img': 'vbmeta_vendor',
  'super.img': 'super',
  'system.img': 'system',
  'vendor.img': 'vendor',
  'product.img': 'product',
  'modem.img': 'modem',
  'misc.img': 'misc',
  'persist.img': 'persist',
  'cust.img': 'cust',
  'xbl.img': 'xbl',
  'abl.img': 'abl',
};

export function mapImageName(name) {
  const b = basename(name).toLowerCase();
  if (FILE_PART[b]) return { partition: FILE_PART[b] };
  const m = b.match(/^(.+?)(?:_(a|b))?\.(img|bin|elf)$/);
  if (!m) return null;
  return { partition: m[1], slot: m[2] || undefined };
}

// 解析 flash-all.sh / flash-all.bat 文本成步骤。
export function parseFlashAll(text, { dir = 'images', slot } = {}) {
  const steps = [];
  let n = 0;
  const add = (s) => steps.push({ id: `s${++n}`, ...s });
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith('::')) continue;
    if (/^(echo|set|rem|@echo)\b/i.test(line)) continue;
    if (!/\bfastboot\b/i.test(line)) continue;

    const isFlash = /\bflash\b/i.test(line);
    if (!isFlash && /\breboot\b/i.test(line)) { add({ op: 'reboot', target: 'system' }); continue; }
    if (!isFlash && /(^|\s)-w(\s|$)/.test(line)) { add({ op: 'wipe' }); continue; }

    const m = line.match(/flash\s+([A-Za-z0-9_\-]+)\s+"?([^"\s]+\.(?:img|bin|elf))"?/i);
    if (m) {
      const partition = m[1];
      const file = m[2].replace(/^.*[\\/]/, '');
      const slotm = line.match(/--slot[= ](a|b|all)/i);
      add({
        op: 'flashFile',
        partition,
        path: join(dir, file),
        ...(slotm ? { slot: slotm[1] } : slot ? { slot } : {}),
      });
    }
  }
  return steps;
}

export function planFromImages(files, { dir = 'images', device, slot } = {}) {
  const steps = [];
  let n = 0;
  for (const f of files || []) {
    const m = mapImageName(f);
    if (!m) continue;
    steps.push({
      id: `s${++n}`,
      op: 'flashFile',
      partition: m.partition,
      path: join(dir, basename(f)),
      ...(m.slot ? { slot: m.slot } : slot ? { slot } : {}),
    });
  }
  return steps;
}

export function parseXiaomi({ dir = 'images', flashAllText, files, device, slot } = {}) {
  const steps = flashAllText
    ? parseFlashAll(flashAllText, { dir, slot })
    : planFromImages(files, { dir, device, slot });
  return { meta: { platform: 'xiaomi', device, package: dir, slot }, steps };
}

// 从已解压的镜像列表（[{name,path,partition,slot}]）直接建步骤。
export function planFromEntries(entries, { device } = {}) {
  const steps = [];
  let n = 0;
  for (const e of entries || []) {
    if (!e || !e.path) continue;
    steps.push({
      id: `s${++n}`,
      op: 'flashFile',
      partition: e.partition || (mapImageName(e.name || '') || {}).partition,
      path: e.path,
      ...(e.slot ? { slot: e.slot } : {}),
    });
  }
  return { meta: { platform: 'xiaomi', device, source: 'extracted' }, steps };
}
