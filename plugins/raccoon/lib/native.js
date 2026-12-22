/**
 * dsh-go native front-end for dsh-raccoon-connect.
 *
 * Reuses the host-half objects (client / store / catalog) built in index.js so
 * QR login, account status and model state all work from the native capsule
 * and panel — no web settings card required.
 *
 * @module dsh-raccoon-connect/native
 */
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const qrcode = require('./vendor/qrcode.cjs')

const CHUNK_MS = 1000

function zhOf(v) {
  const locale = typeof v === 'string' ? v : (v && v.locale)
  return !locale || /^zh/i.test(locale)
}

function clip(s, n = 40) {
  const t = String(s ?? '')
  return t.length <= n ? t : t.slice(0, n - 1) + '…'
}

function safeMessage(error) {
  return clip((error instanceof Error ? error.message : String(error))
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[token]')
    .replace(/Bearer\s+[^\s,]+/giu, 'Bearer [redacted]'), 120)
}

/** Build a PNG data URL for `text` without any image dependency. */
function qrPng(text) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const n = qr.getModuleCount()
  const scale = 6
  const quiet = 4
  const w = (n + quiet * 2) * scale
  const stride = w + 1
  const raw = Buffer.alloc(stride * w, 255)
  for (let y = 0; y < w; y += 1) {
    raw[y * stride] = 0
    for (let x = 0; x < w; x += 1) {
      const mx = Math.floor(x / scale) - quiet
      const my = Math.floor(y / scale) - quiet
      const dark = mx >= 0 && my >= 0 && mx < n && my < n && qr.isDark(my, mx)
      raw[y * stride + 1 + x] = dark ? 0 : 255
    }
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(body.length)
    const t = Buffer.from(type)
    let crc = 0xffffffff
    for (const b of Buffer.concat([t, body])) {
      crc ^= b
      for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
    const c = Buffer.alloc(4)
    c.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
    return Buffer.concat([len, t, body, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(w, 4)
  ihdr[8] = 8
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
  const b64 = png.toString('base64')
  return b64.length <= 65536 ? `data:image/png;base64,${b64}` : ''
}

/** Every patch carries a valid tone so the view never renders an em dash as tone.
 * A tone already set by the caller (e.g. the unclaimed-daily warning) wins. */
function withTone(patch) {
  return {
    ...patch,
    tone: patch.tone ?? (patch.state === 'signed-in' ? 'good' : patch.state === 'expired' ? 'bad' : 'info'),
  }
}

function blank(state = 'loading') {
  return {
    state,
    headline: '',
    hint: '',
    qr: '',
    qrCaption: '',
    credits: '—',
    creditDetail: '—',
    daily: '—',
    rewardState: 'unknown',
    models: 0,
    modelRows: [],
    claimQr: '',
    claimUrl: '',
    claimCaption: '',
    actions: [],
  }
}

/** Points pools, read from the normalized balance (`client.balance()` returns
 * `{ available, pools: [{ key, label, amount }] }` — the raw field names do not
 * survive normalization). */
function poolSummary(balance, zh) {
  const pools = Array.isArray(balance?.pools) ? balance.pools : []
  const labels = zh
    ? { reward: '奖励', daily: '每日', monthly: '会员', topup: '充值' }
    : { reward: 'reward', daily: 'daily', monthly: 'member', topup: 'topup' }
  const parts = pools
    .filter(pool => typeof pool?.amount === 'number' && pool.amount > 0)
    .map(pool => `${labels[pool.key] ?? pool.label ?? pool.key} ${pool.amount}`)
  return parts.length ? parts.join(' · ') : (zh ? '暂无明细' : 'no breakdown')
}

/** Owns all native state; one instance per host. */
export function createNative({ ctx, client, store, catalog, credentialFromTokens, qrLoginUrl, shim }) {
  let api
  let panelEmit
  let pending
  let pollTimer
  let locale = 'zh'
  // Last fetched point history, shared between the bills action and the view
  // (the view function cannot read data bindings, so it renders the table
  // conditionally from this state instead of showing an empty placeholder).
  let billState = { title: '', rows: [] }
  // Today's daily-claim probe, cached per calendar day so the panel refresh
  // does not hammer the prepare endpoint. `points: null` = probe failed.
  let dailyProbe = { date: '', points: null }
  // A freshly minted daily-claim page link + its QR, shown only after the user
  // asks for it from the panel.
  let claimState = { qr: '', url: '', caption: '' }

  const today = () => new Date().toISOString().slice(0, 10)

  const zh = () => zhOf(locale)
  const push = (patch) => { try { panelEmit?.(patch) } catch { /* feed closed */ } }

  async function readSession() {
    try {
      const credential = await store.fresh()
      return credential === undefined ? { state: 'signed-out' } : { state: 'signed-in', credential }
    } catch (error) {
      return { state: 'expired', error: safeMessage(error) }
    }
  }

  function syncVisibility(session) {
    const visible = session.state === 'signed-in'
    if (catalog.isVisible() !== visible) catalog.setVisible(visible)
  }

  async function accountPatch() {
    const session = await readSession()
    syncVisibility(session)
    const next = blank(session.state)
    if (session.state === 'signed-in') {
      next.headline = zh() ? '已登录小浣熊' : 'Signed in'

      try {
        const balance = await client.balance(session.credential)
        const available = balance?.available ?? balance?.credits ?? balance?.balance
        next.credits = available === undefined ? '—' : String(available)
        next.creditDetail = poolSummary(balance, zh())
      } catch { /* keep '—' */ }

      // Daily points must be claimed in the official app (the claim endpoint
      // requires an Aliyun captcha this plugin cannot and should not solve).
      // The prepare step is side-effect free and tells us how much is waiting.
      if (dailyProbe.date !== today()) {
        try {
          const probe = await client.prepareDailyClaim(session.credential)
          dailyProbe = { date: today(), points: probe.points ?? 0 }
        } catch {
          dailyProbe = { date: today(), points: null }
        }
      }
      next.daily = dailyProbe.points === null ? '—' : String(dailyProbe.points)

      // The one-time desktop login reward (`desktop/v1/login/points/grant`)
      // needs no captcha, so the plugin can claim it in-panel. `desktop_login`
      // task state tells whether anything is left to claim.
      try {
        const tasks = await client.biz('GET', '/api/web/points/v1/tasks', { credential: session.credential })
        const states = Array.isArray(tasks?.new_user_task_states) ? tasks.new_user_task_states : []
        const desktop = states.find(task => task?.key === 'desktop_login')
        next.rewardState = desktop === undefined
          ? 'unknown'
          : desktop.status === 'completed' ? 'claimed' : 'available'
      } catch {
        next.rewardState = 'unknown'
      }

      const models = catalog.current()
      next.models = models.length
      next.modelRows = models.slice(0, 20).map(m => ({ title: m.name, subtitle: m.id, icon: 'model' }))

      const unclaimed = typeof dailyProbe.points === 'number' && dailyProbe.points > 0
      if (unclaimed) {
        next.headline = zh() ? `今日有 ${dailyProbe.points} 积分未领取` : `${dailyProbe.points} pts unclaimed today`
        next.tone = 'warn'
      }
      if (next.rewardState === 'available') {
        next.headline = zh() ? '有登录奖励待领取' : 'A login reward is waiting'
        next.tone = 'warn'
      }

      // Carry the claim page QR through to the view when one was requested.
      if (claimState.qr) {
        next.claimQr = claimState.qr
        next.claimUrl = claimState.url
        next.claimCaption = claimState.caption
      }

      next.actions = [
        { label: zh() ? '刷新状态' : 'Refresh', action: 'refresh', icon: 'refresh', style: 'primary' },
        ...(next.rewardState === 'available'
          ? [{ label: zh() ? '领登录奖励' : 'Claim reward', action: 'reward', icon: 'coin' }]
          : []),
        ...(unclaimed
          ? [{ label: zh() ? '扫码领取' : 'Scan to claim', action: 'claim-manual', icon: 'qr' }]
          : []),
        { label: zh() ? '去 App 领取' : 'Claim in app', action: 'open-app', icon: 'external' },
        { label: zh() ? '积分明细' : 'Point history', action: 'bills', icon: 'history' },
        { label: zh() ? '退出登录' : 'Sign out', action: 'logout', icon: 'account' },
      ]

      next.hint = next.rewardState === 'available'
        ? (zh() ? '点「领登录奖励」即可在面板内直接领取。' : 'Tap “Claim reward” to claim it right here.')
        : unclaimed
          ? (zh() ? '点「扫码领取」生成领取页二维码，用手机扫开完成安全验证即可领取；也可直接去官方 App。' : 'Tap “Scan to claim” for a QR to the claim page; or use the official app.')
          : (zh() ? '在模型选择器里选「小浣熊」下的模型即可开始对话。' : 'Pick a 小浣熊 model in the picker.')
    } else if (session.state === 'expired') {
      next.headline = zh() ? '登录已过期' : 'Session expired'
      next.hint = session.error
      next.actions = [{ label: zh() ? '重新扫码登录' : 'Sign in again', action: 'begin', icon: 'account', style: 'primary' }]
    } else {
      next.headline = zh() ? '未登录小浣熊' : 'Not signed in'
      next.hint = zh() ? '点「扫码登录」，用微信扫描二维码并在手机上确认。' : 'Tap “Sign in by QR”, scan with WeChat and confirm.'
      next.actions = [{ label: zh() ? '扫码登录' : 'Sign in by QR', action: 'begin', icon: 'account', style: 'primary' }]
    }
    return withTone(next)
  }

  function pendingPatch() {
    const p = pending
    if (!p) return withTone(blank())
    const next = blank('pending')
    next.headline = p.stage === 'confirm'
      ? (zh() ? '已扫码，请在手机上确认' : 'Scanned — confirm on your phone')
      : (zh() ? '等待扫码…' : 'Waiting for scan…')
    next.hint = zh() ? '用微信扫描下面的二维码，并在手机上确认登录。' : 'Scan the QR code with WeChat and confirm.'
    next.qr = p.qr
    next.qrCaption = p.stage === 'confirm' ? (zh() ? '已扫码' : 'scanned') : (zh() ? '有效期 5 分钟' : 'valid 5 min')
    next.actions = [{ label: zh() ? '取消登录' : 'Cancel', action: 'cancel', icon: 'close' }]
    return withTone(next)
  }

  function stopPoll() {
    if (pollTimer !== undefined) clearInterval(pollTimer)
    pollTimer = undefined
    if (pending) {
      pending.cancelled = true
      void client.cancelQr(pending.code).catch(() => {})
      pending = undefined
    }
  }

  async function beginLogin() {
    stopPoll()
    try {
      const qr = await client.createQr()
      pending = {
        code: qr.qrcodeCode,
        stage: 'waiting',
        qr: qrPng(qrLoginUrl(qr.scanPath, qr.qrcodeCode)),
        expiresAt: Date.now() + qr.expiresIn * 1000,
        busy: false,
        cancelled: false,
      }
      const patch = pendingPatch()
      push(patch)
      const interval = Math.max(1, qr.pollInterval || 2) * 1000
      pollTimer = setInterval(() => void pollOnce(), interval)
      return { patch, toast: zh() ? '二维码已生成，请用微信扫码' : 'QR ready — scan with WeChat' }
    } catch (error) {
      return { toast: clip(zh() ? `登录没起来：${safeMessage(error)}` : `Sign-in failed: ${safeMessage(error)}`) }
    }
  }

  async function pollOnce() {
    const p = pending
    if (!p || p.busy || p.cancelled) return
    p.busy = true
    try {
      const result = await client.pollQr(p.code)
      if (p.cancelled || pending !== p) return
      if (result.status === 'success') {
        stopPoll()
        if (result.accessToken === '') {
          push(await accountPatch())
          return
        }
        try {
          await client.confirmSession(result.accessToken)
          const credential = credentialFromTokens(result.accessToken, result.refreshToken)
          await store.save(credential)
          catalog.setVisible(true)
          await catalog.refresh(client, credential)
          const done = withTone({ ...await accountPatch(), hint: zh() ? '登录成功' : 'Signed in' })
          push(done)
        } catch (error) {
          push(withTone({
            ...blank('expired'),
            headline: zh() ? '登录确认失败' : 'Sign-in failed',
            hint: safeMessage(error),
            actions: [{ label: zh() ? '重试扫码' : 'Retry', action: 'begin', icon: 'refresh', style: 'primary' }],
          }))
        }
        return
      }
      if (result.status === 'canceled' || Date.now() >= p.expiresAt) {
        void beginLogin()
        return
      }
      p.stage = result.status === 'logging' ? 'confirm' : 'waiting'
      if (result.pollInterval !== undefined) {
        if (pollTimer !== undefined) clearInterval(pollTimer)
        pollTimer = setInterval(() => void pollOnce(), Math.max(1, result.pollInterval) * 1000)
      }
      push(pendingPatch())
    } catch (error) {
      if (!p.cancelled && pending === p) push({ ...pendingPatch(), hint: safeMessage(error) })
    } finally {
      p.busy = false
    }
  }

  function view(scope, caps) {
    const isZh = zhOf(caps?.locale)
    // The QR code only exists while a scan login is in flight. Rendering the
    // image node with an empty bound src makes the App show a broken-image
    // placeholder, so omit the node entirely when there is nothing to show.
    const children = [
      { type: 'callout', text: { $: 'data.headline' }, tone: { $: 'data.tone' } },
    ]
    if (pending?.qr) {
      children.push({ type: 'image', src: { $: 'data.qr' }, alt: isZh ? '小浣熊登录二维码' : 'Raccoon login QR code', aspect: 1, caption: { $: 'data.qrCaption' } })
    }
    children.push(
      { type: 'text', text: { $: 'data.hint' }, tone: 'muted' },
      { type: 'metric', label: isZh ? '可用积分' : 'Credits', value: { $: 'data.credits' }, caption: { $: 'data.creditDetail' } },
      { type: 'keyValue', items: [
        [isZh ? '今日赠送' : 'Daily grant', { $: 'data.daily' }],
        [isZh ? '已启用模型' : 'Models', { $: 'data.models' }],
      ] },
      { type: 'list', items: { $: 'data.modelRows' } },
    )
    if (billState.rows.length > 0) {
      children.push(
        { type: 'text', text: billState.title || (isZh ? '最近积分明细' : 'Recent point history'), tone: 'muted' },
        { type: 'table', columns: [{ label: isZh ? '时间' : 'Time' }, { label: isZh ? '说明' : 'Detail' }, { label: isZh ? '积分' : 'Pts', align: 'right' }], rows: billState.rows },
      )
    }
    if (claimState.qr) {
      children.push(
        { type: 'text', text: isZh ? '扫码打开领取页（需完成安全验证）' : 'Scan to open the claim page (captcha required)', tone: 'muted' },
        { type: 'image', src: { $: 'data.claimQr' }, alt: isZh ? '领取页二维码' : 'Claim page QR', aspect: 1, caption: { $: 'data.claimCaption' } },
        { type: 'keyValue', items: [[isZh ? '链接' : 'Link', { $: 'data.claimUrl' }]] },
      )
    }
    children.push({ type: 'actions', items: { $: 'data.actions' } })
    return {
      v: 2,
      type: 'stack',
      title: isZh ? '小浣熊' : 'Raccoon',
      children,
    }
  }

  function attach(dshGo) {
    api = dshGo

    dshGo.panel('raccoon-login', {
      view,
      data: (scope, emit, caps) => {
        locale = String(caps?.locale ?? 'zh')
        panelEmit = emit
        const tick = () => {
          void (pending ? Promise.resolve(pendingPatch()) : accountPatch()).then((patch) => {
            try { emit(patch) } catch { /* feed closed */ }
          })
        }
        tick()
        const timer = setInterval(tick, 30_000)
        return () => { if (panelEmit === emit) panelEmit = undefined; clearInterval(timer) }
      },
      actions: {
        begin: () => beginLogin(),
        cancel: () => {
          stopPoll()
          return { patch: withTone(blank()), toast: zh() ? '已取消登录' : 'Cancelled' }
        },
        refresh: async () => {
          try {
            const session = await readSession()
            if (session.state === 'signed-in') await catalog.refresh(client, session.credential)
          } catch { /* keep cached catalog */ }
          // Force a fresh daily-claim probe so a claim made in the official
          // app is reflected immediately.
          dailyProbe = { date: '', points: null }
          claimState = { qr: '', url: '', caption: '' }
          return { refresh: true, toast: zh() ? '已刷新' : 'Refreshed' }
        },
        reward: async () => {
          const session = await readSession()
          if (session.state !== 'signed-in') {
            return { toast: zh() ? '请先登录' : 'Sign in first' }
          }
          try {
            const result = await client.grantLoginReward(session.credential)
            const patch = await accountPatch()
            return {
              patch,
              toast: result.granted
                ? clip(zh() ? `已领取 ${result.points} 积分` : `Claimed ${result.points}`)
                : clip(zh() ? '没有可领取的奖励（可能已领过）' : 'Nothing to claim'),
            }
          } catch (error) {
            return { toast: clip(zh() ? `领取失败：${safeMessage(error)}` : 'Claim failed') }
          }
        },
        bills: async () => {
          const session = await readSession()
          if (session.state !== 'signed-in') {
            return { toast: zh() ? '请先登录' : 'Sign in first' }
          }
          try {
            const data = await client.biz('GET', '/api/web/points/v1/bills', { credential: session.credential })
            const items = Array.isArray(data?.items) ? data.items.slice(0, 8) : []
            billState = {
              title: zh() ? '最近积分明细' : 'Recent point history',
              rows: items.map(item => [
                String(item?.created_at ?? '').slice(5, 16).replace('T', ' '),
                clip(item?.event_name ?? item?.subtitle ?? item?.biz_type ?? '—', 30),
                item?.points === undefined ? '—' : String(item.points),
              ]),
            }
            // The view renders the table conditionally from billState, so the
            // panel needs a view rebuild (`refresh`), not a data patch.
            return { refresh: true, toast: billState.rows.length ? undefined : (zh() ? '暂无积分明细' : 'No history yet') }
          } catch (error) {
            return { toast: clip(zh() ? `读取明细失败：${safeMessage(error)}` : 'History unavailable') }
          }
        },
        'open-app': () => ({
          link: 'https://xiaohuanxiong.com/work/home',
          toast: zh() ? '请在浏览器登录后在积分页领取每日积分' : 'Sign in on the site, then claim in its points page',
        }),
        'claim-manual': async () => {
          const url = shim?.claimLink?.()
          if (!url) {
            return { toast: zh() ? '领取页暂不可用，请改用官方 App' : 'Claim page unavailable — use the app' }
          }
          claimState = {
            url,
            qr: qrPng(url),
            caption: zh() ? '10 分钟内有效' : 'valid 10 min',
          }
          return {
            refresh: true,
            toast: zh() ? '已生成领取二维码，扫码打开' : 'Claim QR ready — scan it',
          }
        },
        logout: async () => {
          stopPoll()
          await store.clear()
          catalog.setVisible(false)
          billState = { title: '', rows: [] }
          dailyProbe = { date: '', points: null }
          claimState = { qr: '', url: '', caption: '' }
          return { patch: await accountPatch(), toast: zh() ? '已退出登录' : 'Signed out' }
        },
      },
    })

    dshGo.on('raccoon-open', (scope, event) => {
      locale = String(event?.locale ?? 'zh')
      return { open: 'panel:raccoon-login' }
    })

    dshGo.strip('raccoon-state', (scope, emit, caps) => {
      locale = String(caps?.locale ?? 'zh')
      let stopped = false
      let credits = ''
      const tick = async () => {
        if (stopped) return
        try {
          const session = await readSession()
          if (session.state === 'signed-in') {
            try {
              const balance = await client.balance(session.credential)
              const available = balance?.available ?? balance?.credits ?? balance?.balance
              if (typeof available === 'number') credits = String(available)
            } catch { /* keep the last known number */ }
            const text = credits
              ? (zh() ? `小浣熊 ${credits} 分` : `Raccoon ${credits} pts`)
              : (zh() ? '小浣熊 · 已登录' : 'Raccoon · signed in')
            emit({ text: clip(text, 24), icon: 'coin', tone: 'good' })
            return
          }
          credits = ''
          const text = session.state === 'expired'
            ? (zh() ? '小浣熊 · 登录过期' : 'Raccoon · expired')
            : (zh() ? '小浣熊 · 未登录' : 'Raccoon · sign in')
          emit({
            text: clip(text, 24),
            icon: 'account',
            tone: session.state === 'expired' ? 'warn' : 'info',
          })
        } catch { /* keep last value */ }
      }
      void tick()
      // Balance changes slowly; a minute between probes is enough and keeps the
      // strip quiet. The session check piggybacks on the same tick.
      const timer = setInterval(() => void tick(), 60_000)
      return () => { stopped = true; clearInterval(timer) }
    })
  }

  return { attach }
}
