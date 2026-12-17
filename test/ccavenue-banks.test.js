// Net banking bank status from CCAvenue (getJsonData): available (ACTI) and not available now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBanks, createBankList } from '../src/services/ccavenue-banks.js';

const ANSWER = [{ payOptions: JSON.stringify([
  { payOpt: 'OPTNBK', payOptDesc: 'Net Banking', cardsList: JSON.stringify([
    { cardName: 'State Bank of India', cardType: 'NBK', payOptType: 'OPTNBK', status: 'ACTI' },
    { cardName: 'HDFC Bank', cardType: 'NBK', payOptType: 'OPTNBK', status: 'ACTI' },
    { cardName: 'Axis Bank', cardType: 'NBK', payOptType: 'OPTNBK', status: 'DOWN', statusMessage: 'Bank under maintenance' },
    { cardName: 'HDFC Bank', cardType: 'NBK', payOptType: 'OPTNBK', status: 'ACTI' },
  ]) },
  { payOpt: 'OPTCRDC', cardsList: JSON.stringify([{ cardName: 'Visa', cardType: 'CRDC', payOptType: 'OPTCRDC', status: 'ACTI' }]) },
]) }];

test('CCAvenue answer → net banking banks available and not available (cards left out, no repeats)', () => {
  for (const text of [JSON.stringify(ANSWER), 'processData(' + JSON.stringify(ANSWER) + ');']) {
    const r = parseBanks(text);
    assert.deepEqual(r.available.map((b) => b.name), ['HDFC Bank', 'State Bank of India']);
    assert.deepEqual(r.unavailable, [{ name: 'Axis Bank', status: 'DOWN', message: 'Bank under maintenance' }]);
  }
  assert.throws(() => parseBanks('<html>'), /not JSON/);
});

test('bank list: asks CCAvenue with the access code, keeps it 5 minutes, says plainly when it cannot check', async () => {
  let calls = 0, url = '', t = 0;
  const ok = async (u) => { calls++; url = u; return { ok: true, status: 200, text: async () => JSON.stringify(ANSWER) }; };
  const cfg = (accessCode, live) => ({ ccavenue: { accessCode, live } });
  const list = createBankList({ config: cfg('AVAB12', true), fetchImpl: ok, now: () => t });
  const a = await list();
  assert.match(url, /^https:\/\/secure\.ccavenue\.com\/transaction\/transaction\.do\?command=getJsonData&access_code=AVAB12&currency=INR/);
  assert.equal(a.live, true);
  assert.equal(a.available.length, 2);
  await list(); assert.equal(calls, 1, 'cached');
  t = 6 * 60e3; await list(); assert.equal(calls, 2, 'refreshed after 5 minutes');
  // CCAvenue unreachable: the last list, marked stale
  const down = createBankList({ config: cfg('AVAB12', false), fetchImpl: async () => { throw new Error('timeout'); } });
  const d = await down();
  assert.deepEqual([d.live, d.available.length], [false, 0]);
  assert.match(d.error, /Could not reach CCAvenue/);
  const none = await createBankList({ config: cfg('', false), fetchImpl: ok })();
  assert.match(none.error, /not set up/);
});
