// Win / Loss labels (rule editor, Strategy Preview, Day/Week view, Perf
// Trends, Risk, journal AI), the preview updating as the user types, and the
// grade-only AI trade context. Real functions are cut out of the browser
// scripts and run against small fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const APP = read('Denarii.js');
const JAI = read('js/widgets/journal-ai.js');
const GEM = read('js/services/ai/gemini.js');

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

const escapeHtml = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Strategy editor: group editor + preview over currentStrategyGroups
function editor(groups) {
    const els = { 'se-group-editor': { innerHTML: '' }, 'se-preview-body': { innerHTML: '' } };
    const env = {
        currentStrategyGroups: groups, _seSelectedGroupId: groups[0] && groups[0].id, escapeHtml,
        document: { getElementById: (id) => els[id] || null },
    };
    const names = ['_seRenderGroupEditor', '_seRenderPreview', 'updateRuleText', 'getStarDisplay', '_effectiveStars'];
    const code = names.map(n => extractFunction(APP, n)).join('\n');
    const fns = new Function('scope', 'with (scope) { ' + code + '\nreturn { ' + names.join(', ') + ' }; }')(env);
    return { els, env, fns };
}

test('rule editor "applies to" options read Win / Loss; saved values stay winner / loser', () => {
    const ed = editor([{ id: 10, name: 'Entry', rules: [{ id: 1, text: 'Gap up', stars: 3, showWhen: 'loser' }] }]);
    ed.fns._seRenderGroupEditor();
    const html = ed.els['se-group-editor'].innerHTML;
    assert.match(html, /<option value="winner" >Win<\/option>/);
    assert.match(html, /<option value="loser" selected>Loss<\/option>/);
    assert.ok(!/>Winner<|>Loser</.test(html));
});

test('Strategy Preview tags read Win / Loss', () => {
    const ed = editor([{ id: 10, name: 'Entry', rules: [
        { id: 1, text: 'A', stars: 3, showWhen: 'winner' },
        { id: 2, text: 'B', stars: 3, showWhen: 'loser' },
    ] }]);
    ed.fns._seRenderPreview();
    const html = ed.els['se-preview-body'].innerHTML;
    assert.match(html, /se-pv-tag-showwhen">Win</);
    assert.match(html, /se-pv-tag-showwhen">Loss</);
    assert.ok(!/Winners|Losers/.test(html));
});

test('Preview updates as the user types (no "Empty rule" until blur)', () => {
    const ed = editor([{ id: 10, name: 'Entry', rules: [{ id: 1, text: '', stars: 3, showWhen: 'always' }] }]);
    ed.fns._seRenderGroupEditor();
    ed.fns._seRenderPreview();
    assert.match(ed.els['se-preview-body'].innerHTML, /Empty rule/);
    assert.match(ed.els['se-group-editor'].innerHTML, /oninput="updateRuleText\(10,1,this\.value\)"/);
    assert.ok(!/onchange="updateRuleText/.test(ed.els['se-group-editor'].innerHTML));
    ed.fns.updateRuleText(10, 1, 'Gap up');
    assert.ok(ed.els['se-preview-body'].innerHTML.includes('>Gap up<'));
    assert.ok(!ed.els['se-preview-body'].innerHTML.includes('Empty rule'));
});

test('Day, Week, Perf Trends and Risk say wins / losses', () => {
    for (const p of ['js/pages/day-view.js', 'js/pages/week-view.js']) {
        const src = read(p);
        assert.match(src, /metric-label">Wins</, p);
        assert.match(src, /metric-label">Losses</, p);
        assert.ok(!/metric-label">(Winners|Losers)</.test(src), p);
    }
    const pt = read('js/pages/perf-trends.js');
    assert.match(pt, /m\.wins\+' wins'/);
    assert.match(pt, /m\.losses\+' losses'/);
    const risk = read('js/pages/risk.js');
    assert.match(risk, /\(m\.losers\.length !== 1 \? ' losses' : ' loss'\)/);
});

function tradeContext(trade) {
    const env = {
        window: { _jnlSelectedTradeId: trade.id },
        journalData: { trades: [trade] },
        // stripHtml's scratch div: plain text in, plain text out
        document: { createElement: () => { const d = {}; Object.defineProperty(d, 'innerHTML', { set(v) { d.textContent = v; } }); return d; } },
    };
    const code = ['stripHtml', 'truncate', 'buildTradeContext'].map(n => extractFunction(JAI, n)).join('\n');
    return new Function('scope', 'with (scope) { ' + code + '\nreturn buildTradeContext(); }')(env);
}

test('journal AI trade context: Win / Loss outcome and no-grade score text', () => {
    const base = { id: 7, symbol: 'AAA', notes: 'Entered on the reclaim, sized small, exited at target.', setupType: 'Gap' };
    const win = tradeContext(Object.assign({}, base, { pnl: 50,
        strategyScore: { actualScore: 6, maxScore: 8, grade: 'B', allMandatoryFollowed: true } }));
    assert.match(win, /\| Win \|/);
    assert.match(win, /Strategy Rule Score: 6\/8 \(B\)/);

    const loss = tradeContext(Object.assign({}, base, { pnl: -5,
        strategyScore: { actualScore: 0, maxScore: 0, grade: 'F', allMandatoryFollowed: true } }));
    assert.match(loss, /\| Loss \|/);
    assert.match(loss, /Strategy Rule Score: no grade \(no rules apply\)/);
    assert.ok(!/0\/0/.test(loss));
    assert.ok(!/Winner|Loser/.test(win + loss));
});

test('Gemini compact trades send only the stored grade, never the rule snapshot', () => {
    const env = { COMPACT_THRESHOLD: 0 };
    const code = extractFunction(GEM, '_compactTradesForPrompt');
    const compact = new Function('scope', 'with (scope) { ' + code + '\nreturn _compactTradesForPrompt; }')(env);
    const out = compact([
        { symbol: 'AAA', setupType: 'Gap', strategyScore: { grade: 'B', maxScore: 8, actualScore: 6, rules: [{ id: 1, text: 'secret rule' }] } },
        { symbol: 'BBB', setupType: 'Gap', strategyScore: { grade: 'F', maxScore: 0, actualScore: 0 } },
        { symbol: 'CCC' },
    ]);
    assert.equal(out[0].score, 'B');
    assert.ok(!('score' in out[1]));
    assert.ok(!('score' in out[2]));
    assert.ok(!JSON.stringify(out).includes('secret rule'));
    assert.match(GEM, /setup=setupType, score=strategy rule grade'/);
});
