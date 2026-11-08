import type { SiftmarkDatabase } from '../storage/database';
import type { ExternalPlanRecord } from './plan-service';
import type { ExternalResult } from './contracts';

export class DexieExternalPlanRepository {
  constructor(readonly database: SiftmarkDatabase) {}
  async get(id: string) { return this.database.externalPlans.get(id); }
  async put(plan: ExternalPlanRecord) { await this.database.externalPlans.put(plan); }
  async progress(plan: ExternalPlanRecord) {
    await this.database.transaction('rw', this.database.externalPlans, async () => {
      const latest = await this.get(plan.id);
      if (!latest) throw new Error('Plan no longer exists');
      if (latest?.cancelRequested) plan.cancelRequested = true;
      if (latest && !latest.approval) plan.approval = undefined;
      await this.put(plan);
    });
  }
  async claim(id: string, taskId: string) {
    return this.database.transaction('rw', this.database.externalPlans, async () => {
      const plan = await this.get(id);
      if (!plan || plan.taskId !== taskId || !['queued', 'undo_queued'].includes(plan.state)) return undefined;
      plan.state = plan.state === 'queued' ? 'running' : 'undo_running';
      plan.updatedAt = Date.now();
      await this.put(plan);
      return plan;
    });
  }
  async recent() { return this.database.externalPlans.orderBy('updatedAt').reverse().limit(10).toArray(); }
  async change(id: string, work: (plan: ExternalPlanRecord) => Promise<ExternalResult>): Promise<ExternalResult> {
    return this.database.transaction('rw', this.database.externalPlans, this.database.tasks, async () => {
      const plan = await this.get(id);
      return plan ? work(plan) : { ok: false, error: { code: 'not_found', message: '方案不存在' } };
    });
  }
}
