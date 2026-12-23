/**
 * `platform.Audit`: who changed what, and through which app.
 *
 * @module
 */

import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import {
  AccessPoint,
  Module,
  type ModuleEventInfo,
  type ModulePage,
  type ModulePaging,
  On,
  page,
  paging,
} from '@tundralibs/modulator';
import {
  ProductCreated,
  ProductEdited,
  ProductExpired,
  ProductRemoved,
  StockMoved,
} from '../catalog/mod.ts';
import { OrderPaid, OrderPlaced } from '../sales/mod.ts';
import { ShopModule } from '../ShopModule.ts';

const Entry = Guardian.object({
  event: Guardian.string(),
  subject: Guardian.string(),
  actor: Guardian.string(),
  app: Guardian.string(),
});
type Entry = GuardianInfer<typeof Entry>;

@Module({
  namespace: 'platform',
  name: 'Audit',
  description: 'Who changed what, and through which app',
})
export class Audit extends ShopModule {
  @AccessPoint({
    command: 'platform.audit.list',
    permission: 'audit.view',
    effect: 'read',
    summary: 'The changes, newest first',
    input: { window: paging() },
    output: page(Entry),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<Entry>> {
    const { data, total } = await this.db.repo('AuditEntries').find({}, {
      orderBy: { '@at': 'DESC' },
      limit: size,
      offset: (page - 1) * size,
      total: true,
    });
    const rows = data.map(({ event, subject, actor, app }) => ({
      event,
      subject,
      actor,
      app,
    }));
    return { kind: 'page', rows, page, size, total };
  }

  /** In the emitter's unit of work: a change that is undone leaves no entry. */
  @On(
    ProductCreated,
    ProductEdited,
    ProductRemoved,
    ProductExpired,
    StockMoved,
    OrderPlaced,
    OrderPaid,
  )
  async record(
    { subject }: { subject: string },
    { name, caller, raisedFrom }: ModuleEventInfo,
  ): Promise<void> {
    const actor = raisedFrom ?? caller;
    await this.db.repo('AuditEntries').insert({
      event: name,
      subject,
      actor: actor?.id ?? 'unknown',
      app: actor?.app ?? 'none',
    });
  }
}
