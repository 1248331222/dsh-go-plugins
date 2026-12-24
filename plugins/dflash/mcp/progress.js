// MCP（DSH Go 侧）把刷机进度节流写到共享文件，供 DSH Go 插件主面板实时显示。
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

export const PROGRESS_FILE = process.env.FLASH_PROGRESS_FILE || '/sdcard/Download/DSH-Go/flash-progress.json'

let lastAt = 0
let lastPct = null
let lastKey = ''

export async function writeProgress(obj, { throttle = true } = {}) {
  const pct = obj.percentage == null ? null : Math.max(0, Math.min(100, Math.round(Number(obj.percentage))))
  const key = `${obj.running}|${obj.status || ''}|${obj.step || ''}|${obj.partition || ''}|${obj.phase || ''}`
  const now = Date.now()
  if (throttle && key === lastKey && pct === lastPct && now - lastAt < 1000) return
  lastAt = now
  lastPct = pct
  lastKey = key
  try {
    await mkdir(dirname(PROGRESS_FILE), { recursive: true })
    await writeFile(PROGRESS_FILE, JSON.stringify({ ...obj, percentage: pct, ts: now }))
  } catch { /* 进度写失败不影响刷机 */ }
}
