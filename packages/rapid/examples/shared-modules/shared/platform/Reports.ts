/**
 * `platform.Reports`: a slow piece of work. Asking for a report gives a
 * ticket; a job does the work; the ticket says when it is ready.
 *
 * @module
 */

import { inject } from '@tundralibs/doctor';
import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import {
  AccessPoint,
  file,
  Job,
  Module,
  ModuleError,
  type ModuleFile,
  one,
} from '@tundralibs/modulator';
import { TENANTS } from '../ports.ts';
import { ShopModule } from '../ShopModule.ts';

const TicketId = Guardian.string().uuid();
const Ticket = Guardian.object({
  ticket: TicketId,
  status: Guardian.enum(['waiting', 'ready']),
});
type Ticket = GuardianInfer<typeof Ticket>;

@Module({
  namespace: 'platform',
  name: 'Reports',
  description: 'Reports that take a while',
})
export class Reports extends ShopModule {
  private readonly __tenants = inject(TENANTS);

  @AccessPoint({
    command: 'platform.reports.request',
    permission: 'reports.use',
    effect: 'change',
    summary: 'Ask for the sales report; the answer is a ticket',
    input: {},
    output: one(Ticket),
  })
  async request(): Promise<Ticket> {
    const { data } = await this.db.repo('Reports').insert({
      askedBy: this.caller!.id,
    });
    return { ticket: data[0]!.ticket, status: 'waiting' };
  }

  @AccessPoint({
    command: 'platform.reports.status',
    permission: 'reports.use',
    effect: 'read',
    summary: 'Whether a report is ready',
    input: { ticket: TicketId },
    output: one(Ticket),
  })
  async status(ticket: string): Promise<Ticket> {
    const { body } = await this.__find(ticket);
    return { ticket, status: body === null ? 'waiting' : 'ready' };
  }

  @AccessPoint({
    command: 'platform.reports.download',
    permission: 'reports.use',
    effect: 'read',
    summary: 'The finished report',
    input: { ticket: TicketId },
    output: file(),
  })
  async download(ticket: string): Promise<ModuleFile> {
    const { body } = await this.__find(ticket);
    if (body === null) {
      throw new ModuleError('CONFLICT', 'NOT_READY', 'Not ready yet');
    }
    return { kind: 'file', name: 'sales.csv', type: 'text/csv', body };
  }

  @Job({ name: 'platform.buildReports', schedule: '* * * * *' })
  async build(): Promise<{ built: number }> {
    let built = 0;
    for (const tenant of this.__tenants) {
      built += await this.askAsSystem(Reports, { tenant }).buildWaiting();
    }
    return { built };
  }

  /** The reports of one shop. No access point: only the job calls it. */
  async buildWaiting(): Promise<number> {
    const { data } = await this.db.repo('Reports').find(
      { '@body': { $null: true } },
      { limit: 0 },
    );
    if (data.length === 0) return 0;
    const orders = await this.db.repo('Orders').find({}, { limit: 0 });
    const lines = orders.data.map(({ customer, totalCents }) =>
      `${customer},${totalCents / 100}\n`
    );
    for (const { ticket } of data) {
      await this.db.repo('Reports').update(
        { body: `customer,total\n${lines.join('')}` },
        { '@ticket': ticket },
      );
    }
    return data.length;
  }

  private async __find(ticket: string) {
    const { data } = await this.db.repo('Reports').findOne({
      '@ticket': ticket,
      '@askedBy': this.caller!.id,
    });
    if (data) return data;
    throw new ModuleError('NOT_FOUND', 'NO_TICKET', `No ticket '${ticket}'`);
  }
}
