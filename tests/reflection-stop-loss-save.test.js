// Trade Reflection stop-loss wipe (port of cloud 5bb6338): the save read
// stops from 'jnl-stop-loss-rows', which no longer exists, so every save
// (autosave included) wrote stopLosses = [] and nulled the plan metrics.
// Targets and stops now both come from the Planned Levels rows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const JNL = fs.readFileSync(path.join(__dirname, '..', 'js', 'pages', 'journal.js'), 'utf8');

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

const commit = extractFunction(JNL, '_jnlCommitTrade');
const recalc = extractFunction(JNL, '_jnlRecalcMetrics');

test('journal.js no longer references the removed target / stop containers', () => {
    assert.ok(!JNL.includes('jnl-stop-loss-rows'));
    assert.ok(!JNL.includes('jnl-profit-target-rows'));
});

test('Reflection save reads targets and stops from jnl-plan-rows', () => {
    assert.match(commit, /_getRowData\('jnl-plan-rows',\s*'target-price',\s*'target-qty'\)/);
    assert.match(commit, /_getRowData\('jnl-plan-rows',\s*'stop-price',\s*'stop-qty'\)/);
});

test('missing jnl-plan-rows keeps stored levels and plan metrics', () => {
    assert.match(commit, /document\.getElementById\('jnl-plan-rows'\)/);
    assert.match(commit, /console\.warn\(/);
    // Levels and the four plan metrics are written only when the rows exist.
    const guarded = commit.slice(commit.indexOf('if (_planRowsPresent)'));
    const elseIdx = guarded.indexOf('} else {');
    assert.ok(elseIdx > 0);
    assert.match(guarded.slice(0, elseIdx), /trade\.stopLosses\s*=\s*stopLosses/);
    assert.match(guarded.slice(0, elseIdx), /trade\.profitTargets\s*=\s*profitTargets/);
    const metrics = commit.slice(commit.lastIndexOf('if (_planRowsPresent)'));
    for (const f of ['initialTarget', 'tradeRisk', 'plannedRMultiple', 'realizedRMultiple']) {
        assert.match(metrics, new RegExp('trade\\.' + f + '\\s*='), f);
    }
    // Drawdown / runup still recompute outside the guard.
    const beforeMetricGuard = commit.slice(0, commit.lastIndexOf('if (_planRowsPresent)'));
    assert.match(beforeMetricGuard, /trade\.drawdown\s*=\s*m\.drawdown/);
    assert.match(beforeMetricGuard, /trade\.runup\s*=\s*m\.runup/);
});

test('Planned Levels edits mark the trade dirty and autosave', () => {
    assert.match(JNL, /'jnl-tag-rows',\s*'jnl-plan-rows',/);
});

test('Reflection recalc reads stops from jnl-plan-rows', () => {
    assert.match(recalc, /_getRowData\('jnl-plan-rows',\s*'stop-price',\s*'stop-qty'\)/);
});
