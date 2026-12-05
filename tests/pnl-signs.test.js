// Signs on P&L text: "-$x.xx" (never "$-x.xx") for losses, "+$" for gains
// and "$0.00" (no sign) for zero on the fill rows, import preview, delete
// confirm, merge list and Timing Hold Time; Perf Trends day legend and
// titles read Up / Down instead of colour names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const APP = read('Denarii.js');
const JNL = read('js/pages/journal.js');
const PT = read('js/pages/perf-trends.js');
const SETUPS = read('js/pages/setups.js');
const SNAP = read('js/pages/snapshot.js');
const TIMING = read('js/pages/timing.js');

// "(x >= 0 ? '+' : '') + '$' + x.toFixed(2)" prints "$-3.00" for losses.
test('-$ order: no "$-x.xx" P&L builders left in Denarii.js and journal.js', () => {
    for (const [name, src] of [['Denarii.js', APP], ['journal.js', JNL]]) {
        const bad = src.split('\n').filter(l => /pnl|Pnl/.test(l) && /\? '\+' : ''\)? ?\+? ?'?\$/.test(l) && !/Math\.abs/.test(l));
        assert.deepEqual(bad, [], name);
    }
});

test('-$ order: the fixed builders print -$3.00, +$2.00 and $0.00 (zero unsigned)', () => {
    const exprs = [
        [APP, /setCell\(pnlEl, (\(pnl > 0 \? '\+' : pnl < 0 \? '-' : ''\) \+ '\$' \+ Math\.abs\(pnl\)\.toFixed\(2\))/, 'pnl'],
        [JNL, /pnl:\s+(\(totPnl > 0 \? '\+' : totPnl < 0 \? '-' : ''\) \+ '\$' \+ Math\.abs\(totPnl\)\.toFixed\(2\))/, 'totPnl'],
        [JNL, /pnlEl\.textContent = (\(pnl > 0 \? '\+' : pnl < 0 \? '-' : ''\) \+ '\$' \+ Math\.abs\(pnl\)\.toFixed\(2\))/, 'pnl'],
        [APP, /var pnlStr   = (\(t\.pnl > 0 \? '\+' : t\.pnl < 0 \? '-' : ''\) \+ '\$' \+ Math\.abs\(Number\(t\.pnl \|\| 0\)\)\.toFixed\(2\))/, 't'],
        [TIMING, /(\(b\.pnl > 0 \? '\+' : b\.pnl < 0 \? '-' : ''\) \+ '\$' \+ Math\.abs\(b\.pnl\)\.toFixed\(2\))/, 'b'],
        [TIMING, /(\(b\.avgPnL > 0 \? '\+' : b\.avgPnL < 0 \? '-' : ''\) \+ '\$' \+ Math\.abs\(b\.avgPnL\)\.toFixed\(2\))/, 'b'],
    ];
    for (const [src, re, arg] of exprs) {
        const m = re.exec(src);
        assert.ok(m, String(re));
        const f = new Function(arg, 'return ' + m[1]);
        const val = n => arg === 't' ? { pnl: n } : arg === 'b' ? { pnl: n, avgPnL: n } : n;
        assert.equal(f(val(-3)), '-$3.00');
        assert.equal(f(val(2)), '+$2.00');
        assert.equal(f(val(0)), '$0.00');
    }
    assert.match(APP, /\$\{fPnl > 0 \? '\+' : fPnl < 0 \? '-' : ''\}\$\$\{Math\.abs\(fPnl\)\.toFixed\(2\)\}/, 'broker fill rows');
    assert.match(APP, /\$\{trade\.pnl > 0 \? '\+' : trade\.pnl < 0 \? '-' : ''\}\$\$\{Math\.abs\(trade\.pnl\)\.toFixed\(2\)\}/, 'delete confirm');
    for (const src of [APP, JNL]) assert.doesNotMatch(src, />= 0 \? '\+' : '-'/, 'zero never gets a sign');
});

test('Perf Trends: widget titles say Up / Down; saved ids unchanged', () => {
    assert.match(PT, /\{ wid:'red-day-rate',\s+name:'Down Day Rate Trend',/);
    assert.match(PT, /\{ wid:'green-red-days',\s+name:'Up vs Down Days',/);
    assert.match(PT, /widgetHtml\(id, 'Down Day Rate Trend', body, sz, 'red-day-rate'\)/);
    assert.match(PT, /widgetHtml\(id, 'Up vs Down Days', body, sz, 'green-red-days'\)/);
    assert.match(PT, /title: 'Up vs Down Days',/);
    assert.match(PT, /title: 'Down Day Rate Trend',/);
    assert.match(PT, /\{ id:'pt11', wid:'green-red-days',/, 'layout ids kept');
    assert.match(PT, /\{ id:'pt9',  wid:'red-day-rate',/, 'layout ids kept');
    // Layouts store { id, wid, size } only, so titles are never saved.
    assert.match(PT, /_state\.layout\.push\(\{ id:'tu'\+Date\.now\(\), wid:wid, size: def\?def\.def:'medium' \}\);/);
    // No colour words in any displayed string; kebab-case ids are excluded.
    for (const src of [PT, SNAP]) {
        const strings = (src.match(/'[^'\n]*'/g) || []).filter(s => !/^'[a-z0-9-]+'$/.test(s));
        assert.deepEqual(strings.filter(s => /\b(green|red)\b/i.test(s)), []);
    }
});

test('+ sign: Setups P&L uses fmtPnl, Snapshot Avg Win / Largest Win / Best Day signed', () => {
    const m = /function fmt\$\(n\) \{[\s\S]*?\n            \}\s*\/\/[^\n]*\n\s*(function fmtPnl\(n\) \{[^\n]*\})/.exec(SETUPS);
    assert.ok(m, 'fmtPnl present');
    const fmt$ = /(function fmt\$\(n\) \{[\s\S]*?\n            \})/.exec(SETUPS)[1];
    const fns = new Function(fmt$ + '\n' + m[1] + '\nreturn { fmtPnl, fmt$ };')();
    assert.equal(fns.fmtPnl(60), '+$60.00');
    assert.equal(fns.fmtPnl(-65), '-$65.00');
    assert.equal(fns.fmtPnl(0), '$0.00');
    assert.match(SETUPS, /'That gap is ' \+ fmt\$\(gap\)/, 'gap stays unsigned');
    for (const v of ['m.avgWin', 'm.largestWin', 'm.bestDayPnl']) {
        assert.ok(SNAP.includes('(' + v + ">0?'+':'')+fmt$(" + v + ')'), v);
    }
    assert.match(SNAP, /'Commission Paid', kpiHtml\(fmt\$\(m\.totalCommission\)/, 'fees unsigned');
});

test('Perf Trends: day legend reads Up days / Down days', () => {
    assert.match(PT, /name:'Up days'/);
    assert.match(PT, /name:'Down days'/);
    assert.doesNotMatch(PT, /name:'Green'|name:'Red'/);
});
