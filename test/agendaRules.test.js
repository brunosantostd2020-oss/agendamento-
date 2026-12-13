const test = require('node:test');
const assert = require('node:assert/strict');
const { validDate, normalizeTime, previousMonth, publicSlotError } = require('../middleware/agendaRules');
test('rejects impossible dates and normalizes manual hours',()=> {
  assert.equal(validDate('2026-02-30'),false);
  assert.equal(validDate('2028-02-29'),true);
  assert.equal(normalizeTime('9:15'),'09:15');
  assert.equal(normalizeTime('24:00'),null);
});
test('previous month works at year boundary and month end',()=> {
  assert.equal(previousMonth('2026-03-31'),'2026-02');
  assert.equal(previousMonth('2026-01-31'),'2025-12');
});
test('public booking checks blocked days, configured hours and lead time',()=> {
  const cfg={dias_uteis:'1',horarios:'09:00,10:00'};
  const now=Date.parse('2026-12-14T11:00:00Z');
  assert.equal(publicSlotError(cfg,'2026-12-14','09:00',[],now),null);
  assert.ok(publicSlotError(cfg,'2026-12-14','09:00',['todos'],now));
  assert.ok(publicSlotError(cfg,'2026-12-14','11:00',[],now));
  assert.ok(publicSlotError(cfg,'2026-12-15','09:00',[],now));
  assert.ok(publicSlotError(cfg,'2026-12-14','09:00',[],Date.parse('2026-12-14T11:45:00Z')));
});
