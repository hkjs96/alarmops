/** D-68 BUS_ALLOWLIST_GUARD: off (the engine's remove sweep is not deployed) DELETE /accounts/{id} deletes as before; on it is guarded. */
import { describe, expect, it } from 'vitest';
import { body, USERS, world } from './helpers.js';

const newAcc = { awsAccountId: '555555555555', alias: 'x', environment: 'PRD' };

describe('DELETE /accounts/{id} and BUS_ALLOWLIST_GUARD (memory)', () => {
  it('guard off: a fresh account is deleted (200); guard on or unset: 409 BUS_ALLOWLIST_PENDING', async () => {
    for (const [config, want] of [[{ busAllowlistGuard: false }, 200], [{ busAllowlistGuard: true }, 409], [{}, 409]] as const) {
      const w = await world({ config });
      const c = await w.call(USERS.minjae, 'POST', '/customers/cus_mirae/accounts', { body: newAcc });
      expect(c.status, JSON.stringify(config)).toBe(201);
      const r = await w.call(USERS.minjae, 'DELETE', `/accounts/${body(c).id}`);
      expect(r.status, JSON.stringify(config)).toBe(want);
    }
  });
});
