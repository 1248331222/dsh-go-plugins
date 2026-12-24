// DSH Go 引擎侧解包：把线刷包解压到 /sdcard，再扫描出镜像列表（绝对路径 + 分区猜测）。
// 这样九头蛇只需要按路径刷，不必实现 archive。
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join, basename, dirname } from 'node:path'
import { mapImageName } from './parse-xiaomi.js'

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}: ${String(err).slice(-300)}`))))
  })
}

function execOut(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exit ${code}: ${String(err).slice(-300)}`))))
  })
}

export function classify(path) {
  const n = String(path).toLowerCase()
  if (n.endsWith('.tgz') || n.endsWith('.tar.gz')) return 'tgz'
  if (n.endsWith('.tar.md5')) return 'tar.md5'
  if (n.endsWith('.tar')) return 'tar'
  if (n.endsWith('.zip')) return 'zip'
  if (/\.(img|bin|elf)$/.test(n)) return 'image'
  return 'unknown'
}

export async function scanImages(root) {
  const out = []
  async function walk(d) {
    let es = []
    try { es = await readdir(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (e.isFile() && /\.(img|bin|elf)$/i.test(e.name)) {
        const m = mapImageName(e.name)
        out.push({ name: e.name, path: p, partition: m ? m.partition : null, slot: m ? m.slot : undefined })
      }
    }
  }
  await walk(root)
  return out
}

export async function listPackage(path) {
  const kind = classify(path)
  let entries = []
  try {
    if (kind === 'zip') entries = (await execOut('python3', ['-m', 'zipfile', '-l', path])).split('\n')
    else if (kind === 'tgz') entries = (await execOut('tar', ['-tzf', path])).split('\n')
    else if (kind === 'tar' || kind === 'tar.md5') entries = (await execOut('tar', [kind === 'tar.md5' ? '--ignore-zeros' : '-t', '-f', path])).split('\n')
  } catch { /* 列表失败不影响解压 */ }
  return { kind, entries: entries.filter(Boolean).slice(0, 300) }
}

export async function extractPackage(path, dest) {
  let st = null
  try { st = await stat(path) } catch { /* 交给下面的分类去报错 */ }
  // 直接选了一个镜像文件夹：不复印，扫里面的镜像
  if (st && st.isDirectory()) {
    const images = await scanImages(path)
    return { dir: path, kind: 'folder', images }
  }
  const kind = classify(path)
  if (kind === 'image') {
    const m = mapImageName(path)
    return { dir: dirname(path), kind, images: [{ name: basename(path), path, partition: m ? m.partition : null, slot: m ? m.slot : undefined }] }
  }
  await mkdir(dest, { recursive: true })
  if (kind === 'zip') await run('python3', ['-m', 'zipfile', '-e', path, dest])
  else if (kind === 'tgz') await run('tar', ['-xzf', path, '-C', dest])
  else if (kind === 'tar') await run('tar', ['-xf', path, '-C', dest])
  else if (kind === 'tar.md5') await run('tar', ['--ignore-zeros', '-xf', path, '-C', dest])
  else throw new Error('unsupported package: ' + kind)
  const images = await scanImages(dest)
  return { dir: dest, kind, images }
}

export async function readTextAt(path, maxBytes = 200000) {
  const t = await readFile(path, 'utf8')
  return t.length > maxBytes ? t.slice(0, maxBytes) : t
}
