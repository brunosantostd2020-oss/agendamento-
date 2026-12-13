'use strict';
// Browser smoke tests run only against local fixture HTTP server. No production credentials/data.
const assert=require('node:assert/strict'),express=require('express'),path=require('node:path');
const {chromium,devices}=require('playwright');
const app=express(),pub=path.join(__dirname,'../public');app.use(express.json());require('../middleware/calendarAssets')(app);app.use(express.static(pub));
const today=new Date(Date.now()-3*3600000).toISOString().slice(0,10);
const fixture={id:'fixture-1',nome:'Cliente de teste',data:today,horario:'10:00',status:'confirmado',servico:'Corte',duracao:30,telefone:'32999999999'};
let booking=null;
app.get('/login',(_,r)=>r.sendFile(path.join(pub,'login.html')));
app.post('/auth/login',(_,r)=>r.status(401).json({erro:'Credenciais inválidas.'}));
app.post('/auth/recuperar',(_,r)=>r.json({msg:'Confira seu e-mail.'}));
app.get('/agendar/:slug',(_,r)=>r.sendFile(path.join(pub,'agendar.html')));
app.get('/p/:slug/info',(_,r)=>r.json({nome_negocio:'Estabelecimento teste',nicho:'barbearia',config:{cor:'#087e59',dias_uteis:'0,1,2,3,4,5,6',horarios:'10:00,11:00'},turnstile:{enabled:false}}));
app.get('/servicos/publico/:slug',(_,r)=>r.json({servicos:[{id:'srv-1',nome:'Corte',preco:30,duracao:30}]}));
app.get('/p/:slug/equipe',(_,r)=>r.json({funcionarios:[]}));
app.get('/p/:slug/horarios',(_,r)=>r.json({horarios:[{horario:'10:00',disponivel:true},{horario:'11:00',disponivel:false}]}));
app.post('/p/:slug/agendar',(req,r)=>{booking=req.body;r.status(201).json({sucesso:true});});
app.get('/negocio/agenda-calendario',(_,r)=>r.json({agendamentos:[fixture],bloqueios:[]}));
app.get('/__calendar',(_,r)=>r.send(`<!doctype html><html lang="pt-BR"><head><link rel="stylesheet" href="/agenda-calendar.css"></head><body><div id="pg-agenda"><input id="agenda-search"><input id="agenda-date" type="date"><button id="calendar-mode">Calendário</button><button id="list-mode">Lista</button><div id="calendar-panel"><p id="calendar-feedback"></p><div id="agenda-calendar"></div></div><div id="ag-lista-full">Lista alternativa</div></div><script>let filtroAg='';function abrirModalAg(a){document.body.dataset.clicked=a.id}</script><script src="/agenda-calendar.js"></script><script>AgendaCalendar.refresh()</script></body></html>`));
(async()=>{const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const base='http://127.0.0.1:'+server.address().port;let browser;
 try{browser=await chromium.launch({headless:true});const ctx=await browser.newContext({...devices['iPhone 13'],timezoneId:'America/Sao_Paulo'});await ctx.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());const page=await ctx.newPage();page.setDefaultTimeout(15000);
 await page.goto(base+'/login');await page.locator('#email').fill('teste@example.com');await page.locator('#senha').fill('senha-teste');await page.locator('#toggle-pw').click();assert.equal(await page.locator('#senha').getAttribute('type'),'text');await page.locator('#btn-entrar').click();await page.locator('#erro').waitFor({state:'visible'});assert.match(await page.locator('#erro').textContent(),/Credenciais/);await page.locator('#recover-toggle').click();await page.locator('#rec-box').waitFor({state:'visible'});console.log('OK: login e recuperação');
 await page.goto(base+'/agendar/fixture');await page.locator('#btn-prox:not([disabled])').waitFor();assert.equal(await page.locator('#email-cliente').count(),0);await page.locator('#nome').fill('Cliente teste');await page.locator('#telefone').fill('32999999999');await page.locator('#btn-prox').click();await page.locator('.srv-opt').first().click();await page.locator('#btn-prox').click();await page.locator('.cal-dia[onclick]').first().click();await page.locator('.hr-btn:not([disabled])').first().click();await page.locator('#btn-prox').click();await page.locator('#btn-prox').click();await page.locator('#s5.ativa').waitFor();assert.equal(booking.nome,'Cliente teste');assert.equal(booking.email,undefined);assert.equal(booking.servico_id,'srv-1');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);console.log('OK: fluxo público móvel sem e-mail');
 await ctx.close();const desktop=await browser.newContext({viewport:{width:1280,height:800},timezoneId:'America/Sao_Paulo'});const cal=await desktop.newPage();cal.setDefaultTimeout(15000);await cal.goto(base+'/__calendar');await cal.locator('#agenda-calendar .fc-event').first().waitFor();await cal.locator('#agenda-calendar .fc-event').first().click();assert.equal(await cal.locator('body').getAttribute('data-clicked'),'fixture-1');await cal.locator('#list-mode').click();assert.equal(await cal.locator('#ag-lista-full').isVisible(),true);await cal.locator('#calendar-mode').click();assert.equal(await cal.locator('#calendar-panel').isVisible(),true);console.log('OK: FullCalendar, evento e lista alternativa');await desktop.close();
 }finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
