const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
test('calendar frontend parses and uses local pinned assets',()=>{const js=fs.readFileSync(path.join(__dirname,'../public/agenda-calendar.js'),'utf8');new vm.Script(js);assert.match(js,/\/assets\/fullcalendar\//);assert.match(js,/info\.revert\(\)/);});
