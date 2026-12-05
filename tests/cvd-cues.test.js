// Colorblind colors Phase 2: non-colour cues shown only with data-cvd="on".
// The markup is always rendered; CSS hides it unless the switch is on, so
// with the switch off nothing looks different.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const APP = read('Denarii.js');
const CSS = read('css/denarii-ds.css');
const RISK = read('js/pages/risk.js');
const DISC = read('js/pages/discipline.js');
const TIMING = read('js/pages/timing.js');
const SETUPS = read('js/pages/setups.js');

const CVD = CSS.slice(CSS.indexOf('/* ── Colorblind-friendly colors: fixes'));

function extractFunction(src, name) {
    const start = src.indexOf('function ' + name + '(');
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(name);
}
const kpi = new Function(['_kpiClamp01', '_kpiPct', '_kpiGaugeAngle', '_kpiArcPt', '_kpiGauge', '_kpiBalance']
    .map(n => extractFunction(APP, n)).join('\n') + '\nreturn { _kpiGauge, _kpiBalance };')();

test('gauge: Loss / Win end labels inside the arc ends', () => {
    const html = kpi._kpiGauge(1.5);
    assert.match(html, /<text class="kpi-cvd-end" x="14" y="49" text-anchor="start">Loss<\/text>/);
    assert.match(html, /<text class="kpi-cvd-end" x="86" y="49" text-anchor="end">Win<\/text>/);
    assert.ok(html.indexOf('>Win<') < html.indexOf('kpi-gauge-needle'), 'needle drawn over the labels');
});

test('balance bar: W / L labels beside the track ends, on its line; payoff text untouched', () => {
    const html = kpi._kpiBalance(80, -40, 'win');
    assert.match(html, /<span class="kpi-cvd-end kpi-cvd-w">W<\/span><span class="kpi-cvd-end kpi-cvd-l">L<\/span><\/div><div class="kpi-ratio">2\.00R payoff<\/div>/);
    // Outside the track ends, with the track narrowed (colorblind mode only) to make room.
    assert.match(CVD, /:root\[data-cvd="on"\] \.kpi-bal-track \{ margin: 0 14px; \}/);
    assert.match(CVD, /\.kpi-bal-track \.kpi-cvd-w \{ right: calc\(100% \+ 4px\); \}/);
    assert.match(CVD, /\.kpi-bal-track \.kpi-cvd-l \{ left: calc\(100% \+ 4px\); \}/);
    assert.doesNotMatch(CVD, /\.kpi-bal-track \.kpi-cvd-end \{[^}]*top: calc\(100%/, 'no longer under the track');
    // Off: no margin rule outside colorblind mode.
    assert.doesNotMatch(CSS, /(^|\n)\.kpi-bal-track \{[^}]*margin/);
    // Narrow cards: hidden like the gauge labels, full-width track.
    assert.match(CVD, /@container \(max-width: 110px\) \{\s*:root\[data-cvd="on"\] \.kpi-gauge \.kpi-cvd-end,\s*:root\[data-cvd="on"\] \.kpi-bal-track \.kpi-cvd-end \{ display: none; \}\s*:root\[data-cvd="on"\] \.kpi-bal-track \{ margin: 0; \}/);
});

test('CSS: cues hidden unless data-cvd="on"; no height added', () => {
    assert.match(CVD, /\.kpi-cvd-end,\s*\.cvd-best-mark \{ display: none; \}/);
    assert.match(CVD, /:root\[data-cvd="on"\] \.kpi-cvd-end \{ display: inline; \}/);
    assert.match(CVD, /\.kpi-bal-track \.kpi-cvd-end \{[^}]*position: absolute;[^}]*top: 50%;[^}]*transform: translateY\(-50%\);/, 'out of flow, centred on the track');
    assert.match(CVD, /:root\[data-cvd="on"\] tr\.cvd-best-row \{ background: color-mix\(in srgb, var\(--text-primary\) 7%, transparent\) !important; \}/);
    assert.match(CVD, /:root\[data-cvd="on"\] \.cvd-best-mark \{[^}]*display: inline-block;[^}]*white-space: nowrap;/);
});

test('best rows: class and ★ Best marker on Risk, Discipline and Timing', () => {
    assert.equal((RISK.match(/class="cvd-best-row" style="background:rgba\(34,197,94,0\.08\);"/g) || []).length, 2);
    assert.equal((RISK.match(/\(highlight \? '<span class="cvd-best-mark">★ Best<\/span>' : ''\)/g) || []).length, 2);
    assert.match(DISC, /class="cvd-best-row" style="background:rgba\(34,197,94,0\.08\);"/);
    assert.match(DISC, /\(highlight \? '<span class="cvd-best-mark">★ Best<\/span>' : ''\)/);
    assert.match(TIMING, /\(highlight \? ' class="cvd-best-row"' : ''\)/);
    assert.match(TIMING, /esc\(b\.name\) \+ \(highlight \? '<span class="cvd-best-mark">★ Best<\/span>' : ''\)/);
});

test('SERIES_COLORS: colorblind palette has no blue or orange; default unchanged', () => {
    const DEFAULT = "['#60a5fa','#34d399','#f472b6','#fbbf24','#a78bfa','#f97316','#38bdf8','#4ade80']";
    for (const [name, src] of [['setups', SETUPS], ['timing', TIMING]]) {
        assert.ok(src.includes('var SERIES_COLORS = ' + DEFAULT + ';'), name + ' default');
        const m = /if \(document\.documentElement\.getAttribute\('data-cvd'\) === 'on'\) SERIES_COLORS = (\[[^\]]*\]);/.exec(src);
        assert.ok(m, name + ' cvd palette');
        const pal = JSON.parse(m[1].replace(/'/g, '"'));
        assert.equal(pal.length, 8);
        assert.equal(new Set(pal).size, 8);
        for (const c of ['#60a5fa', '#38bdf8', '#f97316']) assert.ok(!pal.includes(c), name + ' drops ' + c);
    }
});

// Local: per-theme tokens and the Blush P&L override exist only under data-cvd="on".
test('CSS: per-theme CVD tokens for all 7 themes, all scoped to data-cvd="on"', () => {
    for (const t of ['denarii-forged', 'soft-dark', 'harbor-light', 'sage-journal', 'dawn-ember', 'warm-midnight', 'blush-power']) {
        assert.match(CSS, new RegExp(':root\\[data-cvd="on"\\]\\[data-theme="' + t + '"\\]\\s*\\{ --success: #[0-9A-F]{6};'), t);
    }
    assert.match(CVD, /:root\[data-cvd="on"\]\[data-theme="blush-power"\] \.trade-pnl\.profit \{ color: var\(--success\); \}/);
    // Every selector that mentions the cvd classes or attribute is inert without it.
    const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map(r => r.split('{')[0]).filter(sel => /data-cvd/.test(sel));
    for (const sel of rules) assert.match(sel.trim().split(',')[0].trim(), /^(:root\[data-cvd="on"\]|@container)/, sel.trim());
});
