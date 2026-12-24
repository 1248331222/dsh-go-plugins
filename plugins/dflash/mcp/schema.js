// 步骤 DSL 校验与风险分级。

export const OPS = new Set([
  'getvar', 'flashFile', 'bootFile', 'erase', 'setActiveSlot',
  'reboot', 'wipe', 'raw', 'sideload', 'fetch', 'setLockMode', 'edl',
]);

// 红线：任何情况下都不自动执行，必须人工确认（erase/wipe/裸命令/改锁/EDL）。
export const HIGH_RISK = new Set(['erase', 'wipe', 'raw', 'setLockMode', 'edl']);

export function stepRisk(step) {
  if (step && step.risk) return step.risk;
  return HIGH_RISK.has(step && step.op) ? 'high' : 'normal';
}

export function validatePlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== 'object') return { ok: false, errors: ['plan 不是对象'] };
  const steps = plan.steps;
  if (!Array.isArray(steps) || steps.length === 0) return { ok: false, errors: ['steps 为空'] };
  const ids = new Set();
  steps.forEach((s, idx) => {
    const at = `steps[${idx}]`;
    if (!s || typeof s !== 'object') { errors.push(`${at} 不是对象`); return; }
    if (!OPS.has(s.op)) errors.push(`${at}.op 不支持: ${s.op}`);
    if (s.id) {
      if (ids.has(s.id)) errors.push(`重复 id: ${s.id}`);
      ids.add(s.id);
    }
    if (s.op === 'flashFile') {
      if (!s.partition) errors.push(`${at} 缺 partition`);
      if (!s.path) errors.push(`${at} 缺 path`);
    }
    if (s.op === 'bootFile' && !s.path) errors.push(`${at} 缺 path`);
    if (s.op === 'raw' && !s.cmd) errors.push(`${at} raw 缺 cmd`);
    if (s.op === 'getvar' && !s.name) errors.push(`${at} getvar 缺 name`);
    if ((s.op === 'erase' || s.op === 'fetch') && !s.partition && s.op === 'erase') {
      errors.push(`${at} erase 缺 partition`);
    }
  });
  return { ok: errors.length === 0, errors };
}
