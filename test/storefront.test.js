const test=require('node:test'),assert=require('node:assert/strict');const {photoUrl,dateWindow,validFlow}=require('../middleware/storefrontRules');
test('image URL accepts HTTPS only',()=>{assert.equal(photoUrl('https://example.com/logo.png'),'https://example.com/logo.png');assert.equal(photoUrl('http://example.com/a'),null);assert.equal(photoUrl('https://a:b@example.com'),null);assert.equal(photoUrl(''), '')});
test('next vacancy range crosses month and year',()=>assert.deepEqual(dateWindow('2026-12-30',4),['2026-12-30','2026-12-31','2027-01-01','2027-01-02']));
test('funnel requires opaque identifier',()=>{assert.equal(validFlow('a'.repeat(32)),true);assert.equal(validFlow('customer@example.com'),false)});
