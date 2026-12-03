// Webull skipped orders, local storage: applyBatch records skips in
// journalData.webullSkipped in the same save as the trades, clears them when
// the order later imports, and rolls both back together on a failed save.
// Ignore (WebullSync.ignoreSkip) only marks a record; it never deletes data
// and never blocks a later import. Symbols, dates and ids are synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../js/services/webull-sync.js');

const root = path.join(__dirname, '..');

function extractFunction(src, name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error(name + ' not found');
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(name + ': unbalanced braces');
}

// The real finalizeTradeSummary from Denarii.js.
const APP = fs.readFileSync(path.join(root, 'Denarii.js'), 'utf8');
const finalize = new Function(['_isOpenTrade', '_contractMultiplier', 'deriveTradeSummaryFromFills', 'finalizeTradeSummary']
    .map(n => extractFunction(APP, n)).join('\n') + '\nreturn finalizeTradeSummary;')();

const ACCOUNT = 'acct-1', J = 'ba_skips', WID = 'A1';
const day = (d, min) => new Date(Date.UTC(2026, 6, d, 14, min || 0)).toISOString();
let seq = 0, nextTradeId = 7000, runSeq = 0;
function fill(o) {
    seq++;
    return Object.assign({
        orderId: 's' + seq, symbol: 'AAA', side: 'BUY', positionIntent: null, status: 'FILLED',
        instrumentType: 'EQUITY', filledQty: 10, filledPrice: 10, filledAt: day(1, seq), placedAt: null,
        fees: 0, legs: [],
    }, o);
}

globalThis.denariiWebull = {
    onBatch: () => () => {}, attach: async () => ({ ok: true }), detach: async () => ({ ok: true }),
    ackBatch: async () => ({ ok: true }),
};

// In-memory journal. save() records the saved JSON (the "disk") and can be
// made to fail with h.failSave = true.
function harness(jd) {
    engine.startBatchHandler(ACCOUNT);
    jd = jd || { trades: [], brokerAccounts: [{ id: J }] };
    const h = { jd, saves: 0, failSave: false, disk: null, acks: [], log: [] };
    h.opts = {
        journalData: jd, getAccountId: () => ACCOUNT, finalize, nextId: () => nextTradeId++,
        save: async () => {
            h.saves++; h.log.push('save');
            if (h.failSave) return { ok: false, error: 'Disk full.' };
            h.disk = JSON.stringify(jd);
            return { ok: true };
        },
        ack: async (runId, r) => { h.log.push('ack'); h.acks.push(r); }, refresh: () => {},
    };
    h.apply = fills => engine.applyBatch({ runId: 'r' + (++runSeq), accountId: ACCOUNT, journalId: J,
        webullAccountId: WID, windowEnd: 'w', fills }, h.opts);
    h.ignore = orderId => engine.ignoreSkip(J, orderId, h.opts);
    h.map = () => (jd.webullSkipped && jd.webullSkipped[J]) || {};
    return h;
}

// ── Pure helpers ──

test('mergeSkips: one record per orderId, skipped qty added up, first reason kept', () => {
    const m = engine.mergeSkips([
        { orderId: 'a', reason: 'r1', details: { skippedQty: 2, filledQty: 5 } },
        { orderId: 'b', reason: 'r2', details: { skippedQty: 1 } },
        { orderId: 'a', reason: 'r3', details: { skippedQty: 3 } },
        null, { reason: 'no id' },
    ]);
    assert.deepEqual(m, [
        { orderId: 'a', reason: 'r1', details: { skippedQty: 5, filledQty: 5 } },
        { orderId: 'b', reason: 'r2', details: { skippedQty: 1 } },
    ]);
});

test("resolvableIds: only ids this journal's webull trades hold in full, minus this run's skips", () => {
    const trades = [
        { brokerAccountId: 'J1', source: 'webull', externalOrderIds: { x: 5, y: 2 } },
        { brokerAccountId: 'J1', source: 'webull', externalOrderIds: { y: 1, z: 4 } },
        { brokerAccountId: 'J2', source: 'webull', externalOrderIds: { w: 9 } },
        { brokerAccountId: 'J1', source: 'csv', externalOrderIds: { v: 9 } },
    ];
    const rows = [
        { order_id: 'x', details: { filledQty: 5 } },   // full → resolved
        { order_id: 'y', details: { filledQty: 4 } },   // 3 of 4 → stays
        { order_id: 'z', details: { filledQty: 4 } },   // full, but skipped again this run
        { order_id: 'w', details: { filledQty: 9 } },   // other journal
        { order_id: 'v', details: { filledQty: 9 } },   // not a webull trade
        { order_id: 'u', details: {} },                 // not imported at all
    ];
    assert.deepEqual(engine.resolvableIds(rows, trades, 'J1', new Set(['z'])), ['x']);
});

test('skip details carry the option contract, price and account; multi-leg reads legs[0]', () => {
    const f = fill({ symbol: 'AAA', instrumentType: 'OPTION', side: 'SELL', positionIntent: 'SELL_TO_CLOSE', filledQty: 2, filledPrice: 1.5,
        legs: [{ symbol: 'AAA', optionType: 'CALL', strike: 50, expiry: '2026-07-17', multiplier: 100 }] });
    const p = engine.buildPreview([f], [], { journalId: J, webullAccountId: WID, finalize, nextId: () => nextTradeId++ });
    assert.deepEqual(p.skipped[0].details, {
        symbol: 'AAA', assetType: 'option', contractName: 'AAA260717C00050000', optionType: 'CALL',
        strike: 50, expiry: '2026-07-17', side: 'SELL', positionIntent: 'SELL_TO_CLOSE',
        skippedQty: 2, filledQty: 2, price: 1.5, filledAt: f.filledAt, status: 'FILLED', webullAccountId: WID,
    });
    const ml = fill({ symbol: 'BBB', instrumentType: 'OPTION', legs: [
        { symbol: 'BBB', optionType: 'put', strike: 20, expiry: '2026-08-21', multiplier: 100 },
        { symbol: 'BBB', optionType: 'PUT', strike: 18, expiry: '2026-08-21', multiplier: 100 }] });
    const d = engine.buildPreview([ml], [], { journalId: J, webullAccountId: WID, finalize }).skipped[0].details;
    assert.equal(d.assetType, 'option');
    assert.equal(d.optionType, 'PUT');
    assert.equal(d.strike, 20);
    assert.equal(d.contractName, '');
});

// ── applyBatch ──

test('applyBatch records skips in the same save as the trades, before the ack', async () => {
    const h = harness();
    const buy = fill({ side: 'BUY', filledQty: 5, filledAt: day(1) });
    const sell = fill({ side: 'SELL', filledQty: 8, filledPrice: 11, filledAt: day(2) });   // 3 of 8 orphaned
    const lone = fill({ symbol: 'CCC', side: 'SELL', filledQty: 2, filledAt: day(3) });     // all orphaned
    const r = await h.apply([buy, sell, lone]);
    assert.equal(r.ok, true);
    assert.equal(r.created, 1);
    assert.equal(r.skippedOpen, 2);
    assert.deepEqual(h.log, ['save', 'ack']);
    assert.equal(h.saves, 1);
    const disk = JSON.parse(h.disk);
    assert.equal(disk.trades.length, 1);
    const saved = disk.webullSkipped[J];
    assert.deepEqual(Object.keys(saved).sort(), [lone.orderId, sell.orderId].sort());
    assert.equal(saved[sell.orderId].status, 'open');
    assert.equal(saved[sell.orderId].reason, 'skipped: opened before start date');
    assert.equal(saved[sell.orderId].details.skippedQty, 3);
    assert.equal(saved[sell.orderId].details.filledQty, 8);
    assert.equal(saved[sell.orderId].seenCount, 1);
    assert.ok(saved[sell.orderId].firstSeenAt && saved[sell.orderId].lastSeenAt);
    assert.deepEqual(engine.openSkips(h.jd).map(s => s.orderId).sort(), [lone.orderId, sell.orderId].sort());
});

test('a batch whose only change is a skip still saves before it acknowledges', async () => {
    const h = harness();
    const r = await h.apply([fill({ side: 'SELL', filledQty: 4, filledAt: day(1) })]);
    assert.equal(r.ok, true);
    assert.equal(r.created, 0);
    assert.equal(r.skippedOpen, 1);
    assert.deepEqual(h.log, ['save', 'ack']);
    assert.equal(Object.keys(JSON.parse(h.disk).webullSkipped[J]).length, 1);
});

test('a failed save leaves trades and skips unchanged and never acks ok', async () => {
    const h = harness();
    const old = fill({ symbol: 'DDD', side: 'SELL', filledQty: 1, filledAt: day(1) });
    await h.apply([old]);
    const before = JSON.stringify(h.jd);

    h.failSave = true;
    const r = await h.apply([fill({ side: 'BUY', filledQty: 5, filledAt: day(2) }),
        fill({ side: 'SELL', filledQty: 8, filledAt: day(3) }), fill({ symbol: 'EEE', side: 'SELL', filledQty: 2, filledAt: day(4) })]);
    assert.equal(r.ok, false);
    assert.equal(h.acks[h.acks.length - 1].ok, false);
    assert.equal(JSON.stringify(h.jd), before);

    // No skip root before the batch: the rollback removes it again.
    const fresh = harness();
    fresh.failSave = true;
    await fresh.apply([fill({ side: 'SELL', filledQty: 4, filledAt: day(5) })]);
    assert.equal(fresh.jd.webullSkipped, undefined);
    assert.equal(fresh.jd.trades.length, 0);
});

test('a skipped order that a later sync imports clears its record in that same save', async () => {
    const h = harness();
    const sell = fill({ side: 'SELL', filledQty: 6, filledPrice: 12, filledAt: day(2) });
    await h.apply([sell]);
    assert.equal(h.map()[sell.orderId].status, 'open');

    // A wider re-read brings the opening buy: the sell now closes it.
    const buy = fill({ side: 'BUY', filledQty: 6, filledPrice: 10, filledAt: day(1) });
    const r = await h.apply([buy, sell]);
    assert.equal(r.ok, true);
    assert.equal(r.created, 1);
    assert.equal(r.resolved, 1);
    assert.equal(r.skippedOpen, 0);
    assert.deepEqual(h.map(), {});
    assert.deepEqual(JSON.parse(h.disk).webullSkipped[J], {});
    assert.equal(engine.openSkips(h.jd).length, 0);
});

test('an order applied in part and skipped for the rest stays open', async () => {
    const h = harness();
    await h.apply([fill({ side: 'BUY', filledQty: 5, filledAt: day(1) })]);
    const sell = fill({ side: 'SELL', filledQty: 8, filledAt: day(2) });
    await h.apply([sell]);
    assert.equal(h.map()[sell.orderId].status, 'open');
    // Read again: the 5 applied are known, the 3 left are skipped again.
    const r = await h.apply([sell]);
    assert.equal(r.resolved, 0);
    assert.equal(h.map()[sell.orderId].status, 'open');
    assert.equal(h.map()[sell.orderId].seenCount, 2);
});

test('a partly filled CANCELLED order is imported, not recorded as a skip', async () => {
    const h = harness();
    const r = await h.apply([
        fill({ side: 'BUY', filledQty: 4, filledAt: day(1) }),
        fill({ side: 'SELL', filledQty: 2, filledPrice: 11, filledAt: day(2) }),
        fill({ side: 'SELL', filledQty: 2, filledPrice: 12, filledAt: day(3), status: 'CANCELLED' }),
    ]);
    assert.equal(r.ok, true);
    assert.equal(r.skipped, 0);
    assert.equal(r.skippedOpen, 0);
    assert.equal(h.jd.trades.length, 1);
    assert.equal(h.jd.trades[0].quantity, 4);
    assert.ok(h.jd.trades[0].exitTime);
    assert.equal(h.jd.webullSkipped, undefined);
});

// ── Ignore ──

test('Ignore marks the record, survives a reload, and never touches webullIgnoredOrders', async () => {
    const h = harness();
    const sell = fill({ side: 'SELL', filledQty: 3, filledAt: day(2) });
    await h.apply([sell]);
    const res = await h.ignore(sell.orderId);
    assert.deepEqual(res, { ok: true, error: null });
    assert.equal(h.map()[sell.orderId].status, 'ignored');
    assert.equal(h.jd.webullIgnoredOrders, undefined);

    // Reload from what was saved.
    const reloaded = JSON.parse(h.disk);
    const rec = reloaded.webullSkipped[J][sell.orderId];
    assert.equal(rec.status, 'ignored');
    assert.ok(rec.ignoredAt);
    assert.equal(rec.details.skippedQty, 3);
    assert.deepEqual(engine.openSkips(reloaded), []);

    // Seen again by a later sync: still ignored, not counted as open.
    const h2 = harness(reloaded);
    const r = await h2.apply([sell]);
    assert.equal(r.skippedOpen, 0);
    assert.equal(h2.map()[sell.orderId].status, 'ignored');
    assert.equal(h2.map()[sell.orderId].seenCount, 2);
});

test('an ignored skip that later imports clears itself; the order is not blocked', async () => {
    const h = harness();
    const sell = fill({ side: 'SELL', filledQty: 6, filledPrice: 12, filledAt: day(2) });
    await h.apply([sell]);
    await h.ignore(sell.orderId);
    const r = await h.apply([fill({ side: 'BUY', filledQty: 6, filledPrice: 10, filledAt: day(1) }), sell]);
    assert.equal(r.created, 1);
    assert.equal(r.resolved, 1);
    assert.deepEqual(h.jd.trades[0].externalOrderIds[sell.orderId], 6);
    assert.deepEqual(h.map(), {});
});

test('a failed Ignore save keeps the record open; nothing is deleted', async () => {
    const h = harness();
    const sell = fill({ side: 'SELL', filledQty: 3, filledAt: day(2) });
    await h.apply([sell]);
    const before = JSON.stringify(h.jd);
    h.failSave = true;
    const res = await h.ignore(sell.orderId);
    assert.equal(res.ok, false);
    assert.match(res.error, /Nothing was changed/);
    assert.equal(JSON.stringify(h.jd), before);
    assert.equal(engine.openSkips(h.jd).length, 1);
    // Unknown or already resolved: nothing to do, nothing saved.
    h.failSave = false;
    const saves = h.saves;
    assert.deepEqual(await h.ignore('nope'), { ok: true, error: null });
    assert.equal(h.saves, saves);
});
