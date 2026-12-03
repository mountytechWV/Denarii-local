// Webull skipped-orders alert (js/services/webull-skips.js): pure helpers,
// the banner / badge / Review / Ignore flow against a fake DOM and a
// journalData-backed WebullSync (the real engine), the Broker Accounts sync
// message, and the index.html / CSS placement rules. Ported from the cloud
// test with the Supabase client replaced by local journal data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ws = require('../js/services/webull-skips.js');
const engine = require('../js/services/webull-sync.js');
const root = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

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

const OPT = {
    journalId: 'ba_1', orderId: 'o1', reason: 'skipped: opened before start date',
    details: {
        symbol: 'AAA', assetType: 'option', contractName: 'AAA260717C00050000', optionType: 'CALL', strike: 50,
        expiry: '2026-07-17', side: 'SELL', positionIntent: 'SELL_TO_CLOSE', skippedQty: 2, filledQty: 2,
        price: 1.5, filledAt: '2026-07-01T14:00:05.000Z', status: 'FILLED', webullAccountId: 'A1',
    },
};
const record = (r, status) => ({ status: status || 'open', reason: r.reason, details: r.details,
    firstSeenAt: '2026-07-02T00:00:00.000Z', lastSeenAt: '2026-07-02T00:00:00.000Z', seenCount: 1 });

test('describe: option and stock orders in the banner wording', () => {
    assert.equal(ws.describe(OPT), 'AAA $50C sell 2 @ 1.5 on 7/1');
    assert.equal(ws.describe({ details: { symbol: 'BBB', assetType: 'stock', side: 'BUY', skippedQty: 3, filledQty: 10, price: 20.5, filledAt: '2026-07-01T14:00:00Z' } }),
        'BBB buy 3 @ 20.5 on 7/1');
    assert.equal(ws.describe({ details: { symbol: 'CCC', assetType: 'option', optionType: 'PUT', strike: 12.5, side: 'SHORT', filledQty: 1 } }),
        'CCC $12.5P short 1');
});

test('bannerText: one order named, several counted, none → no banner', () => {
    assert.deepEqual(ws.bannerText([]), []);
    assert.deepEqual(ws.bannerText([OPT]),
        ["1 Webull order wasn't imported: AAA $50C sell 2 @ 1.5 on 7/1. This trade may show the wrong qty or P&L."]);
    assert.deepEqual(ws.bannerText([OPT, OPT, OPT]),
        ["3 Webull orders weren't imported. These trades may show the wrong qty or P&L."]);
});

test('reasonText: every engine reason has plain words; unknown ones are readable', () => {
    const src = fs.readFileSync(path.join(root, 'js', 'services', 'webull-sync.js'), 'utf8');
    const reasons = new Set((src.match(/'skipped: [a-z ]+'/g) || []).map(s => s.slice(1, -1)).filter(r => r !== 'skipped: status '));
    assert.ok(reasons.size >= 8);
    for (const r of reasons) assert.ok(ws.REASON_TEXT[r], 'no text for ' + r);
    for (const r of Object.values(ws.REASON_TEXT)) assert.ok(!/skipped:/.test(r));
    assert.equal(ws.reasonText('skipped: status REJECTED'), 'Webull reported the order as REJECTED.');
    assert.equal(ws.reasonText('skipped: something new'), 'something new');
});

test('accountLabel: name while linked, "Removed Webull link" otherwise', () => {
    const accts = [{ id: 'ba_1', displayName: 'WB - MARGIN' }];
    assert.equal(ws.accountLabel('ba_1', accts, new Set(['ba_1'])), 'WB - MARGIN');
    assert.equal(ws.accountLabel('ba_1', accts, new Set()), 'Removed Webull link');
    assert.equal(ws.accountLabel('ba_1', accts, null), 'WB - MARGIN');
    assert.equal(ws.accountLabel('ba_gone', accts, null), 'Removed Webull link');
});

test('fillTimeET shows New York time', () => {
    assert.equal(ws.fillTimeET('2026-07-01T14:00:05.000Z'), '07/01/2026, 10:00:05 AM ET');
    assert.equal(ws.fillTimeET(null), '');
});

// ── Browser part against a fake DOM and a journal-backed WebullSync ──

function fakeEl() {
    return { hidden: true, innerHTML: '', textContent: '', title: '', disabled: false,
        classList: { _a: false, contains() { return this._a; } },
        listeners: {}, addEventListener(t, f) { this.listeners[t] = f; }, getAttribute: () => '0', querySelectorAll: () => [] };
}

// o: { skipped: { journalId: { orderId: record } }, accounts, links, failSave, confirm }
function browserHarness(o) {
    const els = {};
    ['wb-skip-banner', 'wb-skip-banner-text', 'wb-skip-review', 'wb-skip-badge', 'wb-skip-modal', 'wb-skip-list', 'wb-skip-error']
        .forEach(id => { els[id] = fakeEl(); });
    const buttons = {};
    els['wb-skip-list'].querySelectorAll = (sel) => {
        const kind = /data-wb-skip-(\w+)/.exec(sel)[1];
        const re = new RegExp('data-wb-skip-' + kind + '="(\\d+)"([^>]*)>', 'g');
        const out = [];
        let m;
        while ((m = re.exec(els['wb-skip-list'].innerHTML))) {
            const b = fakeEl();
            const i = m[1];
            b.getAttribute = () => i;
            b.disabled = /disabled/.test(m[2]);
            out.push(b);
        }
        buttons[kind] = out;
        return out;
    };
    const jd = {
        trades: [], brokerAccounts: o.accounts || [{ id: 'ba_1', displayName: 'WB - MARGIN' }],
        webullSkipped: JSON.parse(JSON.stringify(o.skipped || {})),
    };
    const h = { els, buttons, jd, saves: 0, disk: null, statusCalls: 0 };
    const save = async () => {
        h.saves++;
        if (o.failSave) return { ok: false, error: 'Disk full.' };
        h.disk = JSON.stringify(jd);
        return { ok: true };
    };
    const win = {
        WebullSync: {
            openSkips: engine.openSkips,
            ignoreSkip: (j, id) => engine.ignoreSkip(j, id, { journalData: jd, save }),
        },
        denariiWebull: { status: async () => { h.statusCalls++; return { connected: true, links: (o.links || []).map(id => ({ journalId: id })) }; } },
    };
    const doc = { getElementById: id => els[id] || null };
    const openModal = id => { if (els[id]) els[id].classList._a = true; };
    const src = fs.readFileSync(path.join(root, 'js', 'services', 'webull-skips.js'), 'utf8');
    new Function('window', 'document', 'journalData', 'confirm', 'openModal', 'module', src)(
        win, doc, jd, o.confirm || (() => true), openModal, undefined);
    h.api = win.WebullSkips;
    return h;
}

test('start: open records show the banner and badge; ignored ones do not', async () => {
    const h = browserHarness({ skipped: { ba_1: { o1: record(OPT), o2: record(OPT, 'ignored') } }, links: ['ba_1'] });
    await h.api.start();
    assert.equal(h.els['wb-skip-banner'].hidden, false);
    assert.match(h.els['wb-skip-banner-text'].innerHTML, /1 Webull order wasn&#39;t imported: AAA \$50C sell 2 @ 1.5 on 7\/1/);
    assert.equal(h.els['wb-skip-badge'].hidden, false);
    assert.equal(h.els['wb-skip-badge'].textContent, '1');
});

test('start: no records, no skip root, or a deleted account → banner and badge hidden, nothing thrown', async () => {
    for (const o of [{ skipped: {} }, { skipped: { ba_1: {} } }, { skipped: { ba_gone: { o1: record(OPT) } } }]) {
        const h = browserHarness(o);
        await h.api.start();
        assert.equal(h.els['wb-skip-banner'].hidden, true);
        assert.equal(h.els['wb-skip-badge'].hidden, true);
    }
    const none = browserHarness({});
    delete none.jd.webullSkipped;
    await none.api.start();
    assert.equal(none.els['wb-skip-banner'].hidden, true);
});

test('badge caps at 9+', async () => {
    const many = {};
    for (let i = 0; i < 12; i++) many['o' + i] = record(OPT);
    const h = browserHarness({ skipped: { ba_1: many } });
    await h.api.start();
    assert.equal(h.els['wb-skip-badge'].textContent, '9+');
    assert.match(h.els['wb-skip-banner-text'].innerHTML, /12 Webull orders weren&#39;t imported/);
});

test('Review lists each order with plain-word reason and account; Ignore saves and clears the alert', async () => {
    const h = browserHarness({ skipped: { ba_1: { o1: record(OPT) } }, links: [] });
    await h.api.start();
    h.api.openReview();
    await new Promise(r => setTimeout(r, 0));   // linked journals loaded
    const list = h.els['wb-skip-list'];
    assert.match(list.innerHTML, /Removed Webull link/);   // ba_1 is not linked
    assert.match(list.innerHTML, /closes a position opened before this account&#39;s import start date/);
    assert.ok(!/skipped:/.test(list.innerHTML));
    assert.match(list.innerHTML, /AAA260717C00050000/);
    assert.match(list.innerHTML, /07\/01\/2026, 10:00:05 AM ET/);
    assert.equal(h.buttons.ignore.length, 1);
    assert.ok(!/Retry/.test(list.innerHTML));

    await h.buttons.ignore[0].listeners.click();
    await new Promise(r => setTimeout(r, 0));
    assert.equal(h.saves, 1);
    assert.equal(h.jd.webullSkipped.ba_1.o1.status, 'ignored');
    assert.equal(h.jd.webullIgnoredOrders, undefined);
    assert.equal(h.els['wb-skip-banner'].hidden, true);
    assert.equal(h.els['wb-skip-badge'].hidden, true);
    assert.match(list.innerHTML, /No skipped orders need review/);

    // Ignore survives a reload: a page built from the saved data shows no alert.
    const again = browserHarness({ skipped: JSON.parse(h.disk).webullSkipped });
    await again.api.start();
    assert.equal(again.els['wb-skip-banner'].hidden, true);
    assert.equal(again.jd.webullSkipped.ba_1.o1.status, 'ignored');
});

test('linked account name is shown while the journal is linked', async () => {
    const h = browserHarness({ skipped: { ba_1: { o1: record(OPT) } }, links: ['ba_1'] });
    await h.api.start();
    h.api.openReview();
    await new Promise(r => setTimeout(r, 0));
    assert.match(h.els['wb-skip-list'].innerHTML, /WB - MARGIN/);
});

test('a failed Ignore save keeps the alert and shows the error; cancelling does nothing', async () => {
    const bad = browserHarness({ skipped: { ba_1: { o1: record(OPT) } }, failSave: true });
    await bad.api.start();
    bad.api.openReview();
    await bad.buttons.ignore[0].listeners.click();
    await new Promise(r => setTimeout(r, 0));
    assert.equal(bad.jd.webullSkipped.ba_1.o1.status, 'open');
    assert.equal(bad.els['wb-skip-banner'].hidden, false);
    assert.equal(bad.els['wb-skip-error'].hidden, false);
    assert.match(bad.els['wb-skip-error'].textContent, /Couldn't ignore this order/);

    const no = browserHarness({ skipped: { ba_1: { o1: record(OPT) } }, confirm: () => false });
    await no.api.start();
    no.api.openReview();
    await no.buttons.ignore[0].listeners.click();
    assert.equal(no.saves, 0);
    assert.equal(no.jd.webullSkipped.ba_1.o1.status, 'open');
});

test('details text is escaped in the banner and the list', async () => {
    const evil = { ...OPT, details: { ...OPT.details, symbol: '<img src=x onerror=alert(1)>', assetType: 'stock' } };
    const h = browserHarness({ skipped: { ba_1: { o1: record(evil) } } });
    await h.api.start();
    h.api.openReview();
    assert.ok(!h.els['wb-skip-banner-text'].innerHTML.includes('<img'));
    assert.ok(!h.els['wb-skip-list'].innerHTML.includes('<img'));
});

// ── Broker Accounts: sync message and the list beside Needs review ──

const baSrc = fs.readFileSync(path.join(root, 'js', 'pages', 'broker-accounts.js'), 'utf8');
const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

test('sync message names open skipped orders and points to the alert', () => {
    const make = res => new Function('WebullSync', 'escapeHtml', extractFunction(baSrc, '_wbLastResultHtml') + '\nreturn _wbLastResultHtml;')(
        { lastResult: () => res }, escapeHtml)('ba_1');
    const base = { ok: true, created: 2, updated: 1, review: 0, skipped: 3 };
    assert.equal(make(Object.assign({ skippedOpen: 3 }, base)),
        '<div>Last sync: 2 imported, 1 updated, 0 held for review, 3 skipped</div>' +
        '<div class="wb-warn">3 orders weren\'t imported — see the alert at the top.</div>');
    assert.match(make(Object.assign({}, base, { skipped: 1, skippedOpen: 1 })), /1 order wasn't imported — see the alert at the top\./);
    // Skips already ignored (skippedOpen 0) keep the old message.
    assert.equal(make(Object.assign({ skippedOpen: 0 }, base)),
        '<div>Last sync: 2 imported, 1 updated, 0 held for review, 3 skipped</div>');
});

test('Not imported list sits right after Needs review, with plain-word reasons and Ignore', () => {
    assert.match(baSrc, /html \+= _wbReviewHtml\(wbUi\.journalId\);\r?\n\s*html \+= _wbSkipsHtml\(wbUi\.journalId\);/);
    const fn = new Function('WebullSkips', 'escapeHtml', 'wbUi', extractFunction(baSrc, '_wbSkipsHtml') + '\nreturn _wbSkipsHtml;')(
        { rows: () => [Object.assign({}, OPT)], describe: ws.describe, reasonText: ws.reasonText }, escapeHtml, { reviewBusy: false });
    const html = fn('ba_1');
    assert.match(html, /Not imported \(1\)/);
    assert.match(html, /AAA \$50C sell 2 @ 1\.5 on 7\/1/);
    assert.match(html, /import start date/);
    assert.match(html, /data-wb-skip-order="o1"/);
    assert.ok(!/skipped:/.test(html));
});

// ── index.html placement ──

test('banner and modal sit outside #app-container; <main> stays balanced', () => {
    const app = HTML.indexOf('<div id="app-container"');
    const end = HTML.indexOf('<!-- End of #app-container.');
    const banner = HTML.indexOf('id="wb-skip-banner"');
    const modal = HTML.indexOf('id="wb-skip-modal"');
    assert.ok(app > 0 && end > app);
    assert.ok(banner > 0 && banner < app, 'banner before #app-container');
    assert.ok(modal > end, 'modal after #app-container');
    assert.equal((HTML.match(/<main\b/g) || []).length, (HTML.match(/<\/main>/g) || []).length);
    assert.match(HTML, /id="wb-skip-banner"[^>]*hidden/);
    // Not closable: the only button is Review.
    const block = HTML.slice(banner, app);
    assert.equal((block.match(/<button/g) || []).length, 1);
    assert.match(block, /WebullSkips\.openReview\(\)/);
});

test('badge is on the Dashboard nav item and is not its last span (the collapsed-sidebar label rule)', () => {
    const m = /<button class="nav-item active" data-tab="dashboard"[\s\S]*?<\/button>/.exec(HTML);
    assert.ok(m);
    assert.match(m[0], /id="wb-skip-badge"[^>]*hidden/);
    assert.match(m[0], /<span>Dashboard<\/span><\/button>$/);
});

test('webull-skips.js loads after webull-sync.js; startup calls start without awaiting', () => {
    assert.ok(HTML.indexOf('src="js/services/webull-skips.js') > HTML.indexOf('src="js/services/webull-sync.js'));
    const d = fs.readFileSync(path.join(root, 'Denarii.js'), 'utf8');
    assert.match(d, /try \{ if \(window\.WebullSkips\) window\.WebullSkips\.start\(\); \} catch \(e\)/);
    assert.ok(!/await\s+window\.WebullSkips/.test(d));
});

test('the alert makes no network call', () => {
    const src = fs.readFileSync(path.join(root, 'js', 'services', 'webull-skips.js'), 'utf8');
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|supabase|\/api\//i.test(src));
});

test('banner CSS uses theme tokens only and leaves the KPI grid and filter bar alone', () => {
    const css = fs.readFileSync(path.join(root, 'Denarii.css'), 'utf8');
    const start = css.indexOf('/* ── Webull skipped-orders alert');
    assert.ok(start > 0);
    const block = css.slice(start);
    assert.match(block, /\.wb-skip-banner \{[\s\S]*var\(--danger\)[\s\S]*var\(--bg-card\)[\s\S]*var\(--text-primary\)/);
    assert.match(block, /\.wb-skip-banner\[hidden\] \{ display: none; \}/);
    assert.match(block, /#app-container:not\(\.active\)\) > \.wb-skip-banner \{ display: none; \}/);
    // Only heights change around the app; no rule touches the KPI grid or filter bar.
    const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/stats-grid|filter-bar|kpi|position:\s*(fixed|sticky)/i.test(rules));
    assert.ok(!/(^|[^-])width:\s*\d+px/.test(rules.replace(/@media[^{]*\{/g, '')));
    // Every theme defines the tokens the banner and badge use.
    for (const theme of ['denarii-forged', 'soft-dark', 'harbor-light', 'sage-journal', 'dawn-ember', 'warm-midnight', 'blush-power']) {
        const i = css.indexOf('[data-theme="' + theme + '"] {') >= 0 ? css.indexOf('[data-theme="' + theme + '"] {') : css.indexOf('[data-theme="' + theme + '"]');
        const body = css.slice(i, css.indexOf('}', i));
        for (const tok of ['--danger:', '--bg-card:', '--text-primary:', '--on-danger:']) assert.ok(body.includes(tok), theme + ' lacks ' + tok);
    }
});
