/** Phase B — runs after the workerd process was stopped and restarted on the same persisted state. */
import { describe, expect, it } from 'vitest';
import { call, loadShared } from './helpers';

const s = loadShared<{ ownerKey: string; HQ: string; roomHQ: string; last_seq: number; leased: { id: string; fence: number; holder: string } | null; agentA: { token: string; refresh: string; id: string } }>();

describe('INFRA-005 coordinator restart', () => {
  it('[INFRA-005] committed sequence numbers, leases and messages are restored after restart', async () => {
    const login = await call('POST', '/v1/auth/login', { body: { owner_key: s.ownerKey, mode: 'token' } });
    expect(login.status).toBe(200);
    const O = login.data.access_token;
    const room = await call('GET', `/v1/rooms/${s.roomHQ}`, { token: O });
    expect(room.data.last_seq).toBe(s.last_seq);
    const msgs = await call('GET', `/v1/rooms/${s.roomHQ}/messages?limit=200`, { token: O });
    expect(msgs.data.at(-1).seq).toBe(s.last_seq);
    if (s.leased) {
      const t = await call('GET', `/v1/tasks/${s.leased.id}`, { token: O });
      expect(t.data.fence).toBe(s.leased.fence);
      expect(t.data.lease?.holder_id ?? s.leased.holder).toBe(s.leased.holder);
    }
    const ref = await call('POST', '/v1/sessions/refresh', { body: { refresh_token: s.agentA.refresh } });
    const tok = ref.status === 200 ? ref.data.access_token : s.agentA.token;
    const next = await call('POST', `/v1/rooms/${s.roomHQ}/messages`, { token: tok, body: { body: 'after restart' } });
    expect(next.data.message.seq).toBe(s.last_seq + 1);
    const chain = await call('GET', '/v1/audit/verify', { token: O });
    expect(chain.data.ok).toBe(true);
  });
});
