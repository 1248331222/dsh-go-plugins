// 连接九头蛇（Dioxamine Enhanced）暴露的本地执行服务：异步作业模型 + 进度轮询。
// 九头蛇侧端点：GET /ping；POST /jobs {op,...} -> {jobId}；GET /jobs/:id -> {status, progress?, result?}
export class DioxamineClient {
  constructor({ baseUrl, token, fetchImpl } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '');
    this.token = String(token || '');
    this.fetch = fetchImpl || globalThis.fetch;
    this.onProgress = () => {};
  }

  _url(path) {
    return this.baseUrl + path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(this.token);
  }

  async ping() {
    try {
      const r = await this.fetch(this._url('/ping'), { signal: AbortSignal.timeout(4000) });
      return r.ok;
    } catch {
      return false;
    }
  }

  async submit(step) {
    const body = { ...step };
    delete body.id;
    const r = await this.fetch(this._url('/jobs'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error('submit failed ' + r.status);
    const j = await r.json();
    if (!j || !j.jobId) throw new Error('no jobId');
    return j.jobId;
  }

  async awaitJob(jobId, { timeoutMs = 180000, interval = 250 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const r = await this.fetch(this._url('/jobs/' + encodeURIComponent(jobId)));
      if (!r.ok) throw new Error('job poll failed ' + r.status);
      const s = await r.json();
      if (s.progress) {
        const st = this._step || {};
        this.onProgress({ ...s.progress, op: st.op, partition: st.partition, step: st.id });
      }
      if (s.status === 'done') return { ok: true, data: s.result && s.result.data, raw: s.result && s.result.raw };
      if (s.status === 'error') {
        return {
          ok: false,
          raw: (s.result && (s.result.raw || s.result.message)) || s.message || 'job error',
          code: s.result && s.result.code,
          data: s.result && s.result.data,
        };
      }
      if (Date.now() > deadline) return { ok: false, raw: 'job timeout', code: 'TIMEOUT' };
      await new Promise((res) => setTimeout(res, interval));
    }
  }

  async invoke(step) {
    this._step = step
    const jobId = await this.submit(step);
    return this.awaitJob(jobId);
  }

  async inspect(path) { return (await this.invoke({ op: 'inspect', path })).data; }
  async extract(path, dest, opts = {}) { return (await this.invoke({ op: 'extract', path, dest, ...opts })).data; }
  async readText(path) {
    const r = await this.invoke({ op: 'readText', path });
    if (!r.ok) return null;
    const d = r.data;
    return d && typeof d === 'object' && d.text != null ? d.text : d;
  }
}
