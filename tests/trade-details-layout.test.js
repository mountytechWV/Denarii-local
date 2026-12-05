// Trade details on New Trade and Trade Reflection: three 5-column rows
// (identity + Quantity, option fields, prices / times / fees), in that
// markup order so tab order matches. Ids, handlers and lock classes unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CSS  = fs.readFileSync(path.join(ROOT, 'css', 'denarii-ds.css'), 'utf8');

// The three field rows of a form, each as the list of control ids in order.
function rows(formId) {
    const start = HTML.indexOf('<form id="' + formId + '"');
    const end = HTML.indexOf('nt-section', start);
    const src = HTML.slice(start, end);
    return src.split('<div class="form-grid tf-5col-grid"').slice(1)
        .map(r => [...r.matchAll(/<(?:input|select)[^>]*\sid="([^"]+)"/g)].map(m => m[1]));
}

test('New Trade: identity row, option row, price row', () => {
    assert.deepEqual(rows('trade-form'), [
        ['trade-broker-account', 'asset-type', 'symbol', 'trade-type', 'quantity'],
        ['option-action', 'option-type-input', 'strike-input', 'expiry-input'],
        ['entry-price', 'exit-price', 'entry-time', 'exit-time', 'commission-fees'],
    ]);
    assert.match(HTML, /<div class="form-grid tf-5col-grid" id="option-fields-row" style="display:none;">/);
});

test('Trade Reflection: same order, every field still locked', () => {
    const r = rows('journal-editor-form');
    assert.deepEqual(r, [
        ['jnl-broker-account', 'jnl-asset-type', 'jnl-symbol', 'jnl-trade-type', 'jnl-quantity'],
        ['jnl-option-action', 'jnl-option-type', 'jnl-strike', 'jnl-expiry'],
        ['jnl-entry-price', 'jnl-exit-price', 'jnl-entry-time', 'jnl-exit-time', 'jnl-commission-fees'],
    ]);
    assert.match(HTML, /<div class="form-grid tf-5col-grid" id="jnl-option-fields-row" style="display:none;">/);
    r.flat().forEach(id => assert.match(HTML, new RegExp('id="' + id + '" disabled class="jnl-locked-field"'), id));
    assert.match(HTML, /id="jnl-quantity" disabled class="jnl-locked-field" placeholder="10" step="1" oninput="_jnlRecalcMetrics\(\)"/);
});

test('grid: 5 columns with wider Entry / Exit Time from 1250px, 2 columns below', () => {
    assert.ok(!HTML.includes('tf-4col-grid'));
    assert.match(CSS, /@media \(min-width: 1250px\) \{\s*:is\(#trade-form, #journal-editor-form\) \.tf-5col-grid \{ grid-template-columns: 1fr 1fr 1\.5fr 1\.5fr 1fr !important; \}/);
    assert.match(CSS, /\(max-width: 1249\.98px\) \{\s*:is\(#trade-form, #journal-editor-form\) \.tf-5col-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\) !important; \}/);
});
