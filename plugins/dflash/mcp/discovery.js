// 发现九头蛇的 bridge：开关打开时它把 {enabled,port,token,pid,ts} 写成约定文件，
// DSH Go 读它 -> ping -> 自动连接。两个 App 都有全盘权限，走共享存储即可，无需手动填端口/token。
import { readFile } from 'node:fs/promises';
import { DioxamineClient } from './dioxamine-client.js';

export const DEFAULT_DISCOVERY =
  process.env.DSH_DIOX_FILE || '/sdcard/Download/DSH-Go/dioxamine-bridge.json';

export async function readConnection(file = DEFAULT_DISCOVERY) {
  try {
    const j = JSON.parse(await readFile(file, 'utf8'));
    if (!j || j.enabled === false || !j.port) return null;
    return { baseUrl: `http://127.0.0.1:${j.port}`, token: String(j.token || ''), pid: j.pid, ts: j.ts };
  } catch {
    return null;
  }
}

export async function connect(file = DEFAULT_DISCOVERY, { fetchImpl, timeoutMs = 4000 } = {}) {
  const c = await readConnection(file);
  if (!c) return { connected: false, reason: '未发现 bridge（九头蛇设置里的开关未开？）' };
  const client = new DioxamineClient({ baseUrl: c.baseUrl, token: c.token, fetchImpl });
  const ok = await client.ping();
  return ok
    ? { connected: true, client, baseUrl: c.baseUrl }
    : { connected: false, reason: '端口不通或 token 不符', baseUrl: c.baseUrl };
}
