/**
 * GET /user-contact-links on the memory store: the id of a history row is stable. MemoryApiStore keeps AuditLog in an array and the
 * AUDIT_EXPIRY purge of ANOTHER customer filters that array (memoryStore.ts), so an id that is an array position would move and a saved cursor would skip or repeat rows.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { memoryFixture } from '../../core/test/contract/fixture.js';
import { at } from '../../core/test/world.js';
import type { MemoryApiStore } from '../src/index.js';
import { body } from './helpers.js';
import type { CWorld } from './contract/apiContract.js';
import { lworld, ROOT } from './contract/userContactLinkContract.js';

let w: CWorld;
afterEach(async () => { await w?.fx.close(); });

describe('history row ids survive the AUDIT_EXPIRY purge of another customer (memory)', () => {
  it('limit=1: the first row keeps its id, the saved cursor still continues, and the pages together equal the list from before the purge', async () => {
    w = await lworld(async (seed) => memoryFixture(seed as MemoryApiStore));
    // A hanbit audit row that is not protected, written BEFORE the link rows: the purge removes it and shifts every later array position.
    await w.fx.repo.recordAudit({ at: at(1), customerId: 'cus_hanbit', actorType: 'USER', actorId: 'usr_minjae', action: 'contact.update', targetType: 'Contact', targetId: 'ct_sora', before: null, after: null });
    const patch = async (min: number, userId: string, contactId: string | null) => {
      w.sim.now = at(min);
      expect((await w.call(ROOT, 'PATCH', `/users/${userId}`, { body: { contactId } })).status).toBe(200);
    };
    await patch(10, 'usr_op', 'ct_free');
    await patch(20, 'usr_op', 'ct_free2');
    await patch(30, 'usr_linked', null);
    await patch(40, 'usr_op2', 'ct_b');
    await patch(50, 'usr_op2', null);

    const list = async (query: Record<string, string>) => body(await w.call(ROOT, 'GET', '/user-contact-links', { query }));
    const full = async (): Promise<any[]> => {
      const out: any[] = [];
      let cursor: string | null = null;
      do { const r: any = await list({ limit: '1', ...(cursor ? { cursor } : {}) }); out.push(...r.items); cursor = r.nextCursor; } while (cursor !== null && out.length < 100);
      return out;
    };
    const beforePurge = await full();
    expect(beforePurge.length).toBeGreaterThanOrEqual(5);

    const page1 = await list({ limit: '1' });
    expect(page1.items).toHaveLength(1);
    const savedId: string = page1.items[0].id;
    const savedCursor: string = page1.nextCursor;
    expect(savedCursor).not.toBeNull();
    expect(savedId).toBe(beforePurge[0].id);

    await w.fx.setCustomerStatus('cus_hanbit', 'TERMINATED');
    const res = await w.fx.repo.runRetentionStage!('cus_hanbit', 'AUDIT_EXPIRY', { deadlineMs: Date.now() + 60_000, now: new Date(), days: null });
    expect(res.counts.AuditLog).toBeGreaterThanOrEqual(1); // the purge really filtered the array

    const again = await list({ limit: '1' });
    expect(again.items[0].id).toBe(savedId);
    const rest: any[] = [];
    let cursor: string | null = savedCursor;
    while (cursor !== null && rest.length < 100) { const r: any = await list({ limit: '1', cursor }); rest.push(...r.items); cursor = r.nextCursor; }
    const joined = [page1.items[0], ...rest].map((i) => i.id);
    expect(new Set(joined).size).toBe(joined.length);
    expect(joined).toEqual(beforePurge.map((i) => i.id));
  });
});
