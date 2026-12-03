// JSON backup import version guards. An encrypted backup's `version` is its
// export format (1); a plain JSON file is the journal itself, so its
// `version` is the journal schema (2 or 3), which the schema migrations
// handle on unlock. Plain v2 and v3 files import; a newer export format and
// a journal newer than the app's schema are still refused.
// Same approach as quick-notes-kept.test.js: importFromJSON is cut out of the
// source and run inside a `with` scope where unknown globals are inert.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'Denarii.js'), 'utf8');

function extractFunction(src, name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error(name + ' not found');
    const isAsync = src.slice(start - 6, start) === 'async ';
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return (isAsync ? 'async ' : '') + src.slice(start, i + 1);
    }
    throw new Error(name + ': unbalanced braces');
}

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});

function sandbox(src, fnNames, vals) {
    const code = fnNames.map(n => extractFunction(src, n)).join('\n');
    const target = Object.assign({}, vals);
    const scope = new Proxy(target, {
        has: (t, k) => typeof k === 'string',
        get: (t, k) => {
            if (typeof k !== 'string') return undefined;
            if (k in t) return t[k];
            if (k in globalThis) return globalThis[k];
            return inert;
        },
    });
    const fns = new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + fnNames.join(',') + '};\n})(); }')(scope);
    return { fns, g: target };
}

function makeDocument() {
    const els = {};
    const mk = id => ({ id, value: '', style: {}, click() {} });
    return { getElementById: id => (els[id] = els[id] || mk(id)) };
}

const CURRENT_SCHEMA_VERSION = Number(APP.match(/const CURRENT_SCHEMA_VERSION = (\d+);/)[1]);
const CURRENT_EXPORT_VERSION = Number(APP.match(/const CURRENT_EXPORT_VERSION = (\d+);/)[1]);

// Runs importFromJSON on the file text. -> { saved, alerts, unlocked }
async function runImport(fileText) {
    const document = makeDocument();
    const log = { saved: null, alerts: [], unlocked: 0 };
    let loading = null;
    const prompts = ['pw-12345678', 'pw-12345678', 'trader'];
    const imp = sandbox(APP, ['importFromJSON'], {
        document, decrypt: s => JSON.parse(s), CURRENT_EXPORT_VERSION, CURRENT_SCHEMA_VERSION,
        LEGAL_BUNDLE_VERSION: '2.0',
        FileReader: class { readAsText(text) { loading = this.onload({ target: { result: text } }); } },
        window: { showPromptModal: async () => prompts.shift() },
        DekCrypto: { isWrapReadable: () => false, hashSecret: async s => 'h:' + s.length },
        initDB: async () => {}, currentAccountId: null,
        getAuthRecordByUsername: async () => null, generateRecoveryKey: () => 'RK',
        saveAuthRecord: async r => Object.assign({ id: 'acc2' }, r),
        setActiveAccount: async () => {},
        getAuthRecordById: async () => ({ legalAcceptedVersion: '2.0' }),
        unlockApp() { log.unlocked++; }, showLegalAcceptanceModal() {},
        alert: m => { log.alerts.push(m); },
    });
    imp.g.saveToIndexedDB = async () => { log.saved = JSON.parse(JSON.stringify(imp.g.journalData)); return { ok: true }; };
    await imp.fns.importFromJSON();
    document.getElementById('json-input').onchange({ target: { files: [fileText] } });
    await loading;
    return log;
}

const plainJournal = version => ({ version, trades: [{ id: 1, symbol: 'AAA', pnl: 5 }], strategies: [], brokerAccounts: [] });

test('the app is at export format 1 and journal schema 3', () => {
    assert.equal(CURRENT_EXPORT_VERSION, 1);
    assert.equal(CURRENT_SCHEMA_VERSION, 3);
});

for (const version of [2, 3]) {
    test('a plain v' + version + ' JSON export imports', async () => {
        const log = await runImport(JSON.stringify(plainJournal(version)));
        assert.ok(log.saved, 'imported journal was saved');
        assert.equal(log.saved.version, version, 'schema left for the migrations on unlock');
        assert.equal(log.saved.trades.length, 1);
        assert.equal(log.unlocked, 1);
        assert.ok(!log.alerts.some(m => /newer/.test(m)), 'not refused');
    });
}

test('an encrypted backup with the current export format imports', async () => {
    const file = { version: 1, encrypted: true, data: JSON.stringify(plainJournal(3)), auth: null };
    const log = await runImport(JSON.stringify(file));
    assert.ok(log.saved);
    assert.equal(log.saved.version, 3);
});

test('an encrypted backup from a newer export format is refused', async () => {
    const file = { version: 2, encrypted: true, data: JSON.stringify(plainJournal(3)), auth: null };
    const log = await runImport(JSON.stringify(file));
    assert.equal(log.saved, null);
    assert.equal(log.alerts.length, 1);
    assert.match(log.alerts[0], /newer version of Denarii \(export format v2\)/);
});

test('a plain file naming a newer export format is refused', async () => {
    const log = await runImport(JSON.stringify(Object.assign(plainJournal(3), { exportVersion: 2 })));
    assert.equal(log.saved, null);
    assert.match(log.alerts[0], /export format v2/);
});

test('a plain journal newer than v3 is refused', async () => {
    const log = await runImport(JSON.stringify(plainJournal(4)));
    assert.equal(log.saved, null);
    assert.equal(log.alerts.length, 1);
    assert.match(log.alerts[0], /newer version of Denarii \(schema v4\)/);
});

test('an encrypted backup holding a journal newer than v3 is refused', async () => {
    const file = { version: 1, encrypted: true, data: JSON.stringify(plainJournal(4)), auth: null };
    const log = await runImport(JSON.stringify(file));
    assert.equal(log.saved, null);
    assert.match(log.alerts[0], /schema v4/);
});
