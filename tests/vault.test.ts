// The vault on the device, against a stand-in server that behaves like the real one.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LockedError, normalizeCode, newRecoveryCode, Vault, type VaultRow } from '../src/lib/vault';

function fakeServer() {
  let row: VaultRow | null = null;
  let sec: { pin: string; rec: string; half: string; failed: number } | null = null;
  const h = (s: string) => createHash('sha256').update(s).digest('hex');
  const tryIt = (proof: string, which: 'pin' | 'recovery') => {
    if (!sec) return { ok: false, error: 'No PIN has been set' };
    if (sec.failed >= 5) return { ok: false, wait_seconds: 30 };
    if (h(proof) !== (which === 'pin' ? sec.pin : sec.rec)) {
      sec.failed++;
      return { ok: false, tries_left: Math.max(0, 5 - sec.failed), wait_seconds: sec.failed >= 5 ? 30 : 0 };
    }
    sec.failed = 0;
    return { ok: true, server_half: sec.half };
  };
  const seen: Record<string, unknown>[] = [];
  return {
    seen,
    vaultRow: async () => row,
    rpc: async (fn: string, a: any = {}): Promise<any> => {
      seen.push(a);
      if (fn === 'vault_status') return { exists: !!sec, failed: sec?.failed ?? 0, wait_seconds: 0 };
      if (fn === 'vault_create') {
        row = { salt: a.p_salt, wrapped_key: a.p_wrapped_key, recovery_salt: a.p_recovery_salt, wrapped_key_recovery: a.p_wrapped_key_recovery };
        sec = { pin: h(a.p_pin_proof), rec: h(a.p_recovery_proof), half: a.p_server_half, failed: 0 };
        return null;
      }
      if (fn === 'vault_unlock') return tryIt(a.p_pin_proof, 'pin');
      if (fn === 'vault_change_pin') {
        const r = tryIt(a.p_proof, a.p_with);
        if (!r.ok) return r;
        row = { salt: a.p_salt, wrapped_key: a.p_wrapped_key, recovery_salt: a.p_recovery_salt ?? row!.recovery_salt, wrapped_key_recovery: a.p_wrapped_key_recovery ?? row!.wrapped_key_recovery };
        sec = { ...sec!, pin: h(a.p_pin_proof), half: a.p_server_half, rec: a.p_recovery_proof ? h(a.p_recovery_proof) : sec!.rec };
        return { ok: true };
      }
      throw new Error(fn);
    },
  };
}

describe('the vault on the device', () => {
  it('seals text so only the key opens it, and the server never gets the PIN or the key', async () => {
    const server = fakeServer();
    const v = new Vault(server);
    const code = await v.create('2580');
    expect(code).toMatch(/^([A-Z2-9]{4}-){5}[A-Z2-9]{4}$/);
    const s = await v.seal('meet at 5');
    expect(s.startsWith('kitt1:')).toBe(true);
    expect(s).not.toContain('meet');
    expect(await v.seal('meet at 5')).not.toBe(s); // a new random start each time
    expect(await v.open(s)).toBe('meet at 5');
    const sent = JSON.stringify(server.seen);
    expect(sent).not.toContain('2580');
    expect(sent).not.toContain(code);
    // locked: nothing opens (except what isn't sealed)
    v.lock();
    expect(v.isOpen).toBe(false);
    await expect(v.open(s)).rejects.toBeInstanceOf(LockedError);
    await expect(v.seal('x')).rejects.toBeInstanceOf(LockedError);
    expect(await v.open('plain')).toBe('plain');
    // a fresh device: the PIN opens it again
    const other = new Vault(server);
    expect(await other.unlock('1111')).toMatchObject({ ok: false, triesLeft: 4 });
    expect(await other.unlock('2580')).toEqual({ ok: true });
    expect(await other.open(s)).toBe('meet at 5');
  }, 30_000);

  it('a forgotten PIN: the recovery code sets a new one (and a new code); the old code is used up', async () => {
    const server = fakeServer();
    const v = new Vault(server);
    const code = await v.create('2580');
    const s = await v.seal('hello');
    const d2 = new Vault(server);
    expect((await d2.recover('WRONG-CODE-0000-0000-0000-0000', '9999')).ok).toBe(false);
    const r = await d2.recover(code.toLowerCase().replace(/-/g, ' '), '9999');
    expect(r.ok).toBe(true);
    expect(await d2.open(s)).toBe('hello');
    expect(await new Vault(server).unlock('9999')).toEqual({ ok: true });
    expect((await new Vault(server).unlock('2580')).ok).toBe(false);
    expect((await new Vault(server).recover(code, '1234')).ok).toBe(false);
    if (r.ok) expect((await new Vault(server).recover(r.newCode, '1234')).ok).toBe(true);
  }, 60_000);

  it('changes the PIN with the current one', async () => {
    const server = fakeServer();
    const v = new Vault(server);
    await v.create('2580');
    expect((await v.changePin('0000', '1357')).ok).toBe(false);
    expect((await v.changePin('2580', '1357')).ok).toBe(true);
    expect(await new Vault(server).unlock('1357')).toEqual({ ok: true });
  }, 60_000);

  it('locks itself after a while without use', async () => {
    const v = new Vault(fakeServer());
    v.idleMs = 50;
    await v.create('2580');
    expect(v.isOpen).toBe(true);
    await new Promise((r) => setTimeout(r, 120));
    expect(v.isOpen).toBe(false);
  }, 30_000);

  it('reads recovery codes however they are typed', () => {
    const c = newRecoveryCode();
    expect(normalizeCode(c.toLowerCase().replace(/-/g, ''))).toBe(c);
    expect(normalizeCode('abcd efgh')).toBe('ABCD-EFGH');
  });
});
