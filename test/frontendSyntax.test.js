const test=require('node:test');const fs=require('node:fs');const vm=require('node:vm');const path=require('node:path');
for(const name of ['painel.html','agendar.html','gestao.html','login.html'])test('inline scripts parse: '+name,()=>{const html=fs.readFileSync(path.join(__dirname,'../public',name),'utf8');for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)){if(match[1].trim())new vm.Script(match[1],{filename:name});}});
for(const name of ['config-agenda.js','relogio-brasilia.js','login.js','gestao-app.js','privacidade-valores.js'])test('frontend script parses: '+name,()=>new vm.Script(fs.readFileSync(path.join(__dirname,'../public',name),'utf8'),{filename:name}));

for(const name of ['acompanhar.js','agenda-calendar.js'])test('frontend script parses: '+name,()=>new vm.Script(fs.readFileSync(path.join(__dirname,'../public',name),'utf8'),{filename:name}));
