// 确定性执行内核：状态机 + 每步校验 + 有界自动重试 + 决策点返回。
// AI 只在这里返回的决策点上介入；内核不会自由发命令。
import { stepRisk } from './schema.js';

const AUTO_REMEDY = new Set(['retry_partition', 'reconnect', 'reenter_fastboot', 'retry']);

export class Supervisor {
  constructor({ executor, plan, diagnose, bootVerify, maxAutoRetries = 2, onEvent = () => {} }) {
    this.ex = executor;
    this.plan = plan;
    this.diagnose = diagnose || (() => ({ risk: 'confirm', remedy: { type: 'manual' }, explain: 'no playbook' }));
    this.bootVerify = bootVerify || (async () => ({ booted: true, evidence: 'assumed' }));
    this.maxAutoRetries = maxAutoRetries;
    this.onEvent = onEvent;

    this.i = 0;
    this.approved = new Set();
    this.attempts = {};
    this.facts = {};
    this.log = [];
  }

  emit(e) {
    const ev = { at: Date.now(), ...e };
    this.log.push(ev);
    try { this.onEvent(ev); } catch { /* observer must not break the loop */ }
  }

  async run() {
    while (this.i < this.plan.steps.length) {
      const step = this.plan.steps[this.i];
      const risk = stepRisk(step);
      if (risk === 'high' && !this.approved.has(step.id)) {
        this.emit({ type: 'need_approval', step: step.id, op: step.op });
        return { status: 'need_approval', step };
      }

      this.emit({ type: 'step_start', step: step.id, op: step.op, partition: step.partition });
      const res = await this.ex.invoke(step);

      if (!res || !res.ok) {
        const raw = (res && (res.raw || res.code)) || '';
        const diag = this.diagnose(raw, { device: this.plan.meta && this.plan.meta.device, facts: this.facts, step });
        const auto = diag.risk === 'auto' && diag.remedy && AUTO_REMEDY.has(diag.remedy.type);
        const tried = this.attempts[step.id] || 0;
        if (auto && tried < this.maxAutoRetries) {
          this.attempts[step.id] = tried + 1;
          this.emit({ type: 'auto_remedy', step: step.id, remedy: diag.remedy, attempt: tried + 1, cause: diag.cause });
          if (this.ex.recover) await this.ex.recover(diag.remedy, step);
          continue; // 重刷当前分区（整段）
        }
        this.emit({ type: 'error', step: step.id, diagnosis: diag, raw });
        return { status: 'error', step, diagnosis: diag, raw };
      }

      if (step.op === 'getvar') this.facts[step.name] = res.data != null ? res.data : res.raw;
      this.emit({ type: 'step_ok', step: step.id, op: step.op });
      this.i++;
    }

    const boot = await this.bootVerify(this.facts);
    if (boot && boot.booted) {
      this.emit({ type: 'done' });
      return { status: 'done', evidence: boot.evidence };
    }
    const diag = this.diagnose((boot && boot.raw) || 'bootloop: device did not reach system', { phase: 'boot', facts: this.facts });
    this.emit({ type: 'boot_failed', diagnosis: diag, evidence: boot && boot.evidence });
    return { status: 'boot_failed', diagnosis: diag, evidence: boot && boot.evidence };
  }

  approve(stepId) { this.approved.add(stepId); }
  async resume() { return this.run(); }
  snapshot() {
    return {
      index: this.i,
      total: this.plan.steps.length,
      facts: { ...this.facts },
      attempts: { ...this.attempts },
      log: this.log.slice(-50),
    };
  }
}
