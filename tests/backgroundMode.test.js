// Unit tests for electron/backgroundMode.js v2 (plain node, no Electron runtime).
// v2 contract: cursor marked ONLY on confirmed presentation (true); 'deferred' is
// session-skipped unmarked; false stays unseen and retries; first tick primes silently.
// Run: node tests/backgroundMode.test.js
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const realFs = require('node:fs');
const bm = require(path.join(__dirname, '..', 'electron', 'backgroundMode.js'));

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log('ok -', name); })
    .catch((e) => { console.error('FAIL -', name, e); process.exitCode = 1; });
}

const tmpDir = realFs.mkdtempSync(path.join(os.tmpdir(), 'bm-test-'));
const cursorAt = (f) => bm.createCursorStore(realFs, path.join(tmpDir, f));

(async () => {
  await test('settings defaults (background off, startAtLogin off)', () => {
    const s = bm.createSettingsStore(realFs, path.join(tmpDir, 's1.json'));
    assert.deepStrictEqual(s.read(), { backgroundMode: false, startAtLogin: false });
  });
  await test('settings write persists and merges', () => {
    const file = path.join(tmpDir, 's2.json');
    const s = bm.createSettingsStore(realFs, file);
    s.write({ backgroundMode: true });
    const s2 = bm.createSettingsStore(realFs, file);
    assert.strictEqual(s2.read().backgroundMode, true);
    s2.write({ startAtLogin: true });
    assert.deepStrictEqual(s2.read(), { backgroundMode: true, startAtLogin: true });
  });
  await test('cursor store has/mark/list persists across instances', () => {
    const file = path.join(tmpDir, 'c1.json');
    const c = bm.createCursorStore(realFs, file);
    assert.strictEqual(c.has('abc'), false);
    c.mark('abc');
    const c2 = bm.createCursorStore(realFs, file);
    assert.strictEqual(c2.has('abc'), true);
    assert.deepStrictEqual(c2.list(), ['abc']);
  });
  await test('parseGviz unwraps google wrapper', () => {
    const payload = 'google.visualization.Query.setResponse({"table":{"rows":[{"c":[{"v":"a"}]}]}});';
    assert.strictEqual(bm.parseGviz(payload).length, 1);
    assert.deepStrictEqual(bm.parseGviz('garbage'), []);
  });
  await test('legacyRowsToMessages: broadcast for all, individual only for matching hw id', () => {
    const rows = [
      { c: [{ v: 'ts' }, { v: 'hw' }, null, null, { v: 'ind' }, { v: 'bcast' }] }, // header (skipped)
      { c: [{ v: '2026-11-25' }, { v: 'hw-999' }, null, null, { v: 'other device msg' }, null] },
      { c: [{ v: '2026-11-25' }, { v: 'hw-123' }, null, null, { v: 'my device msg' }, null] },
      { c: [{ v: '2026-11-25' }, { v: '' }, null, null, null, { v: 'everyone msg' }] },
    ];
    const msgs = bm.legacyRowsToMessages(rows, 'hw-123');
    assert.strictEqual(msgs.length, 2);
    assert.strictEqual(msgs[0].body, 'everyone msg', 'newest-first');
    assert.strictEqual(msgs[1].body, 'my device msg');
  });
  await test('legacyRowsToMessages skips malformed/empty rows', () => {
    assert.strictEqual(bm.legacyRowsToMessages([{ c: null }, { c: [] }, null], 'hw-123').length, 0);
  });
  await test('feedRowsToMessages maps feed rows (header skipped, newest-first)', () => {
    const rows = [
      { c: [{ v: 'feed_id' }, { v: 'title' }, { v: 'message' }] },
      { c: [{ v: '7' }, { v: 'Feed Title' }, { v: 'Feed Body' }] },
    ];
    const msgs = bm.feedRowsToMessages(rows);
    assert.strictEqual(msgs.length, 1);
    assert.strictEqual(msgs[0].id, 'feed_7');
    assert.strictEqual(msgs[0].body, 'Feed Body');
  });

  // ---- v2 poller contract ----
  await test('priming: first tick marks everything and presents nothing', async () => {
    const cursor = cursorAt('p1.json');
    const presented = [];
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'm1', body: 'a' }, { id: 'm2', body: 'b' }],
      cursorStore: cursor,
      onNotification: async (m) => { presented.push(m.id); return true; },
    });
    await poller.tick();
    assert.deepStrictEqual(presented, [], 'prime presents nothing');
    assert.ok(cursor.has('m1') && cursor.has('m2'), 'prime marks all current messages');
    await poller.tick();
    assert.deepStrictEqual(presented, [], 'already-present feed never presented after prime');
  });
  await test('confirmed presentation (true) marks cursor, never re-presented', async () => {
    const cursor = cursorAt('p2.json');
    const presented = [];
    let feed = [];
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => feed,
      cursorStore: cursor,
      onNotification: async (m) => { presented.push(m.id); return true; },
    });
    await poller.tick(); // prime empty
    feed = [{ id: 'n1', body: 'new' }];
    await poller.tick();
    assert.deepStrictEqual(presented, ['n1']);
    assert.ok(cursor.has('n1'));
    await poller.tick();
    assert.deepStrictEqual(presented, ['n1'], 'marked id not re-presented');
  });
  await test('failed presentation (false) leaves cursor UNMARKED and retries next round', async () => {
    const cursor = cursorAt('p3.json');
    const attempts = [];
    let fail = true;
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'f1', body: 'fragile' }],
      cursorStore: cursor,
      onNotification: async (m) => { attempts.push(m.id); return fail ? false : true; },
      prime: false, // message present from the start, as if it arrived after priming
    });
    await poller.tick();
    assert.deepStrictEqual(attempts, ['f1'], 'first attempt happened');
    assert.strictEqual(cursor.has('f1'), false, 'failed id NOT cursor-marked');
    await poller.tick();
    assert.deepStrictEqual(attempts, ['f1', 'f1'], 'unmarked id retried next round');
    fail = false;
    await poller.tick();
    assert.deepStrictEqual(attempts, ['f1', 'f1', 'f1'], 'retried until confirmed');
    assert.ok(cursor.has('f1'), 'marked once confirmed');
    await poller.tick();
    assert.strictEqual(attempts.length, 3, 'no further attempts after confirmation');
  });
  await test("'deferred' is session-skipped without cursor mark", async () => {
    const cursor = cursorAt('p4.json');
    let calls = 0;
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'd1', body: 'deferred msg' }],
      cursorStore: cursor,
      onNotification: async () => { calls++; return 'deferred'; },
      prime: false,
    });
    await poller.tick();
    await poller.tick();
    assert.strictEqual(calls, 1, 'deferred id not retried this session');
    assert.strictEqual(cursor.has('d1'), false, 'deferred id NOT cursor-marked');
  });
  await test('empty body is cursor-marked without presentation (no infinite retry)', async () => {
    const cursor = cursorAt('p5.json');
    let calls = 0;
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'e1', body: '' }],
      cursorStore: cursor,
      onNotification: async () => { calls++; return true; },
      prime: false,
    });
    await poller.tick();
    await poller.tick();
    assert.strictEqual(calls, 0);
    assert.ok(cursor.has('e1'));
  });
  await test('poller swallows fetch errors', async () => {
    const poller = bm.createPoller({
      fetchText: async () => { throw new Error('network down'); },
      parse: async () => [],
      cursorStore: cursorAt('p6.json'),
      onNotification: () => { throw new Error('must not be called'); },
    });
    await poller.tick();
  });
  await test('poller never double-runs while a tick is in flight', async () => {
    let resolveFetch; const gate = new Promise((r) => { resolveFetch = r; });
    let fetches = 0;
    const poller = bm.createPoller({
      fetchText: () => { fetches++; return gate; },
      parse: async () => [],
      cursorStore: cursorAt('p7.json'),
      onNotification: () => {},
    });
    const t1 = poller.tick();
    const t2 = poller.tick();
    resolveFetch('x');
    await Promise.all([t1, t2]);
    assert.strictEqual(fetches, 1);
  });

  // ---- toast backoff ----
  await test('backoff: increments on false, resets on true and deferred', () => {
    const b = bm.createToastBackoff({ threshold: 3 });
    b.record(false); b.record(false);
    assert.strictEqual(b.failures, 2);
    assert.strictEqual(b.shouldSkip(), false);
    b.record(true);
    assert.strictEqual(b.failures, 0, 'confirmed show resets');
    b.record(false); b.record(false);
    b.record('deferred');
    assert.strictEqual(b.failures, 0, 'deferred resets');
    b.record(false); b.record(false); b.record(false);
    assert.strictEqual(b.shouldSkip(), true, 'skips at threshold');
  });
  await test('backoff + poller composition: attempts stop at threshold, failed ids never marked', async () => {
    const backoff = bm.createToastBackoff({ threshold: 3 });
    const cursor = cursorAt('p8.json');
    let attempts = 0;
    // presenter mimics the host wiring: skip when backoff says so, record outcomes
    const presenter = async (m) => {
      if (backoff.shouldSkip()) return false;
      attempts++;
      backoff.record(false); // permanent failure host (no daemon / unsigned build)
      return false;
    };
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'x1', body: 'never deliverable' }],
      cursorStore: cursor,
      onNotification: presenter,
      prime: false,
    });
    for (let i = 0; i < 6; i++) await poller.tick();
    assert.strictEqual(attempts, 3, 'attempts stop at threshold');
    assert.strictEqual(cursor.has('x1'), false, 'failed id never cursor-marked');
  });

  console.log(passed + ' tests passed');
  realFs.rmSync(tmpDir, { recursive: true, force: true });
})();
