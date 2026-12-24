// 错误 → 诊断 → 解释/建议/修复 手册。risk=auto 的可由内核自动重试；其余交 AI/人工。

const RULES = [
  {
    id: 'locked',
    test: /(flashing is not allowed|not allowed for locked|device is locked|not allowed in this state)/i,
    cause: 'Bootloader 未解锁',
    severity: 'fatal',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'unlock_bootloader' },
    explain: '设备处于锁定状态，Fastboot 拒绝刷写。需先在开发者选项/厂商流程解锁 BL（会清空数据）。',
  },
  {
    id: 'arb',
    test: /(anti-rollback|rollback index|anti rollback)/i,
    cause: '防回滚(ARB)保护',
    severity: 'fatal',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'use_matching_or_newer_firmware' },
    explain: '固件比设备当前防回滚版本旧，被拒绝。换与设备匹配或更新的版本。',
  },
  {
    id: 'nospace',
    test: /(not enough space|too large|exceeds partition)/i,
    cause: '分区空间不足',
    severity: 'high',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'check_super_or_wipe' },
    explain: '镜像超过分区大小（常见于 super 逻辑分区）。需用正确的 super 镜像，或先擦除并调整分区。',
  },
  {
    id: 'nopart',
    test: /(unknown partition|partition table doesn't exist|partition not found|invalid partition|could not find partition)/i,
    cause: '分区名或槽位错误',
    severity: 'high',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'fix_partition_and_slot' },
    explain: '设备上没有该分区。检查 `getvar all` 的分区名与 A/B 槽位后缀（_a/_b 或 --slot）。',
  },
  {
    id: 'usbdrop',
    test: /(no such device|status read failed|error reading sparse|connection reset|transport error|usb.*(error|disconnect|fail))/i,
    cause: 'USB/OTG 连接中断',
    severity: 'high',
    risk: 'auto',
    remedy: { type: 'reconnect', action: 'replug_and_reflash_partition' },
    explain: '传输中断，多为 OTG 线材/供电/接口问题。重插回 fastboot 后对该分区整段重刷，不续写。',
  },
  {
    id: 'sparse',
    test: /(invalid sparse|sparse file format|sparse.*corrupt)/i,
    cause: '镜像稀疏格式异常',
    severity: 'high',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'use_raw_image_or_reextract' },
    explain: 'sparse 镜像损坏或不被支持。换回 raw 镜像，或重新解压确认完整。',
  },
  {
    id: 'preflash',
    test: /(preflash validation failed)/i,
    cause: '预校验失败（摩托等）',
    severity: 'fatal',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'official_signed_or_unlock' },
    explain: '需要官方签名包或已解锁。',
  },
  {
    id: 'noload',
    test: /(cannot load|couldn'?t load|no such file)/i,
    cause: '镜像文件缺失/路径错误',
    severity: 'high',
    risk: 'auto',
    remedy: { type: 'retry', action: 'verify_file_path' },
    explain: '找不到镜像文件。核对解压目录与文件名，修正后重试该步。',
  },
  {
    id: 'battery',
    test: /(battery.*low|charge the device|low battery)/i,
    cause: '电量过低',
    severity: 'high',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'charge_first' },
    explain: '电量不足，先充电到安全水位再刷。',
  },
  {
    id: 'bootloop',
    test: /(bootloop|stuck at|did not boot|not booted|boot failed|boot_failed)/i,
    cause: '刷完无法正常开机',
    severity: 'high',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'reflash_vbmeta_switch_slot_wipe' },
    explain: '常见为 vbmeta/verity、活动槽位或 super/init_boot 缺失。建议：重刷 vbmeta(disable-verity/verification)、切换活动槽、必要时 -w 清数据。',
  },
];

export function diagnose(raw, ctx = {}) {
  const s = String(raw == null ? '' : raw);
  for (const r of RULES) {
    if (r.test.test(s)) return { ...r, raw: s };
  }
  return {
    id: 'unknown',
    cause: '未识别的错误',
    severity: 'unknown',
    risk: 'confirm',
    remedy: { type: 'manual', action: 'inspect_raw' },
    explain: '未识别的 fastboot 输出，需人工判断。原始：' + s.slice(0, 200),
    raw: s,
  };
}

export const RULES_LIST = RULES;
