// Port 8 readers: a stored score with nothing to grade (grade null, maxScore 0)
// is shown as "—" / "no grade" and never counted as an F, and a trade taken off
// its strategy (no Setup Type) keeps its old score out of every reader.
// The real code is cut out of the browser scripts and run with small stubs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const READ = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const APP = READ('Denarii.js');
const SETUPS = READ('js/pages/setups.js');
const RV = READ('js/pages/reviews.js');
const AI = READ('js/widgets/journal-ai.js');
const GEM = READ('js/services/ai/gemini.js');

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

const NO_GRADE = { strategyId: 1, followedRules: [], actualScore: 0, maxScore: 0, percentage: 0,
    grade: null, allMandatoryFollowed: true, rules: [] };
const GRADED = { strategyId: 1, followedRules: [1], actualScore: 3, maxScore: 5, percentage: 60,
    grade: 'D', allMandatoryFollowed: true, rules: [] };
const LESSON = 'Waited for the break and sized to plan.';
const on = sc => ({ id: 'a', symbol: 'AAPL', pnl: 10, setupType: 'Breakout', lessons: LESSON, strategyScore: sc });
const off = sc => ({ id: 'b', symbol: 'MSFT', pnl: 10, setupType: '', lessons: LESSON, strategyScore: sc });

// Dashboard trades table, Strategy Grade column: the one `var sg = ...` line.
const dashLine = APP.match(/\r?\n\s*(var sg = [^\r\n]+)\r?\n/)[1];
const dashGrade = new Function('t', dashLine + '\nreturn sg;');

// Setups "Performance by Grade": the condition that admits a trade.
const setupsCond = SETUPS.match(/\r?\n\s*if \((t\.setupType && t\.strategyScore && t\.strategyScore\.grade[^\r\n]*)\) \{\r?\n\s*var g = t\.strategyScore\.grade;/)[1];
const setupsCounts = new Function('t', 'return !!(' + setupsCond + ');');

function journalAi(trades) {
    const stubs = {
        journalData: { trades },
        window: {
            _jnlSelectedTradeId: null,
            _rvGetReview: () => null, _rvGetTrades: () => trades, _rvPeriodLabel: () => 'Nov 2026',
            _rvCalcMetrics: () => ({ count: trades.length, totalPnl: 0, winCount: 0, grossWin: 0, grossLoss: 0,
                avgWin: 0, avgLoss: 0, largestWin: 0, largestLoss: 0 }),
        },
        document: { createElement: () => ({ set innerHTML(v) { this.textContent = String(v).replace(/<[^>]*>/g, ''); } }) },
    };
    const code = ['stripHtml', 'truncate', 'buildTradeContext', 'buildPeriodContext'].map(n => extractFunction(AI, n)).join('\n');
    const fns = new Function(...Object.keys(stubs), code + '\nreturn { buildTradeContext, buildPeriodContext };')(...Object.values(stubs));
    return { fns, win: stubs.window };
}

function geminiCompact(trades) {
    const code = extractFunction(GEM, '_compactTradesForPrompt');
    return new Function('COMPACT_THRESHOLD', code + '\nreturn _compactTradesForPrompt;')(0)(trades);
}

function reviews(strategies, trades) {
    const captured = {};
    const stubs = {
        journalData: { strategies },
        _rvSnap: { monthly: { layout: ['probe'], editMode: false } },
        RV_SNAP_LIB: { monthly: [{ id: 'probe', render: ctx => { Object.assign(captured, ctx); return ''; } }] },
        RV_SNAP_DEFAULT: { monthly: ['probe'] },
        escH: v => String(v),
    };
    const names = ['pad', 'todayISO', 'isoWeekNum', 'weekKey', 'sunWeekKey', 'defaultKey', 'periodRange',
        'periodLabel', 'stepKey', '_tradePnl', '_tradeDay', 'buildSnapshot'];
    const R = new Function(...Object.keys(stubs), names.map(n => extractFunction(RV, n)).join('\n') +
        '\nreturn { buildSnapshot };')(...Object.values(stubs));
    R.buildSnapshot('monthly', { totalPnl: 0 }, trades, null);
    return captured;
}

test('grade null: Dashboard Strategy Grade shows "—", never F or blank', () => {
    assert.equal(dashGrade(on(NO_GRADE)), '—');
    assert.equal(dashGrade(on(Object.assign({}, NO_GRADE, { grade: 'F' }))), '—', 'a 0-point score is no grade');
    assert.equal(dashGrade(on(GRADED)), 'D');
    assert.equal(dashGrade({ setupType: 'Breakout', strategyScore: null }), '');
});

test('grade null: Setups grade table and Reviews plan adherence skip it', () => {
    assert.equal(setupsCounts(on(NO_GRADE)), false);
    assert.equal(setupsCounts(on(GRADED)), true);
    const day = '2026-11-02';
    const ctx = reviews([{ id: 1, name: 'Breakout', groups: [] }], [
        Object.assign(on(GRADED), { date: day }),
        Object.assign(on(NO_GRADE), { date: day }),
    ]);
    assert.equal(ctx.planAdh, 60);
    assert.equal(ctx.ruleViolations, 0);
});

test('grade null: AI trade context, period lines and Gemini say no grade, never F', () => {
    const { fns, win } = journalAi([on(NO_GRADE)]);
    win._jnlSelectedTradeId = 'a';
    const tc = fns.buildTradeContext();
    assert.match(tc, /Strategy Rule Score: no grade \(no rules apply\)/);
    assert.doesNotMatch(tc, /\(F\)|\(null\)/);
    const pc = fns.buildPeriodContext('monthly', '2026-11');
    assert.match(pc, /\| Rules: no grade/);
    assert.doesNotMatch(pc, /Rules: 0\/0/);
    const c = geminiCompact([on(NO_GRADE), on(GRADED)]);
    assert.equal('score' in c[0], false);
    assert.equal(c[1].score, 'D');
});

test('taken off its strategy: no score in the AI context, Dashboard, Setups or Reviews', () => {
    // Dashboard: no grade at all, not even a dash.
    assert.equal(dashGrade(off(GRADED)), '');
    assert.equal(dashGrade(off(NO_GRADE)), '');
    // Setups grade table: not counted.
    assert.equal(setupsCounts(off(GRADED)), false);
    // AI: the trade's own context and period lines leave the score out.
    const { fns, win } = journalAi([off(GRADED)]);
    win._jnlSelectedTradeId = 'b';
    assert.doesNotMatch(fns.buildTradeContext(), /Strategy Rule Score/);
    assert.doesNotMatch(fns.buildPeriodContext('monthly', '2026-11'), /Rules:/);
    // Gemini: not sent.
    assert.equal('score' in geminiCompact([off(GRADED)])[0], false);
    // Reviews: outside plan, not in adherence or violations.
    const missed = Object.assign({}, GRADED, { allMandatoryFollowed: false, rules: [
        { id: 3, text: 'Stop below range', isMandatory: true, answered: true, followed: false, showWhen: 'always' }] });
    const ctx = reviews([{ id: 1, name: 'Breakout', groups: [] }], [Object.assign(off(missed), { date: '2026-11-02' })]);
    assert.equal(ctx.planAdh, null);
    assert.equal(ctx.outsidePlan, 1);
    assert.equal(ctx.freqViolation, null);
});

test('Reviews: a score kept from another strategy (moved while open) is left out', () => {
    const day = '2026-11-02';
    const strategies = [{ id: 1, name: 'Breakout', groups: [] }, { id: 2, name: 'Gap N Go', groups: [] }];
    const ctx = reviews(strategies, [
        Object.assign(on(GRADED), { date: day }),
        Object.assign(on(Object.assign({}, GRADED, { percentage: 10 })), { date: day, setupType: 'Gap N Go' }),
    ]);
    assert.equal(ctx.planAdh, 60);
});

test('Reviews: violations use the current rules until versioning exists; stale snapshot entries do not count', () => {
    const s = { id: 1, name: 'Breakout', groups: [{ id: 1, name: 'Entry', rules: [
        { id: 1, text: 'Clean break', stars: 3, isMandatory: false, showWhen: 'always' },
        { id: 3, text: 'Stop below range', stars: 5, isMandatory: true, showWhen: 'always' },
        { id: 7, text: 'Size to plan', stars: 5, isMandatory: true, showWhen: 'loser' },
    ] }] };
    const day = '2026-11-02';
    const trades = [
        // Legacy score: followedRules only; 3 missed, 7 is loser-only so not on a winner.
        { date: day, pnl: 10, setupType: 'Breakout', strategyScore: { strategyId: 1, followedRules: [1],
            percentage: 50, grade: 'F', maxScore: 9, allMandatoryFollowed: false } },
        // Snapshot: 3 missed; 99 (removed) and 7 (hidden on a winner) don't count.
        { date: day, pnl: 10, setupType: 'Breakout', strategyScore: { strategyId: 1, followedRules: [1],
            percentage: 30, grade: 'F', maxScore: 9, allMandatoryFollowed: false, rules: [
                { id: 3, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Stop below range' },
                { id: 7, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Size to plan' },
                { id: 99, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Old retired' },
                { id: 98, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Old retired' },
                { id: 97, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Old retired' },
            ] } },
    ];
    const ctx = reviews([s], trades);
    assert.equal(ctx.freqViolation, 'Stop below range');
    assert.equal(ctx.planAdh, 40);
});
