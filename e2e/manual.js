'use strict';
const assert = require('node:assert/strict'),
  express = require('express'),
  path = require('node:path');
const { chromium } = require('playwright'),
  { randomUUID } = require('node:crypto');
// Execute apenas em um PostgreSQL descartável de testes, porta 55186, usuário ag_fixture.
// O navegador usa uma sessão de teste somente em loopback. Nenhum contato é feito com terceiros.
if (
  process.env.NODE_ENV !== 'test' ||
  process.env.DATABASE_URL !== 'postgresql://ag_fixture@127.0.0.1:55186/postgres'
)
  throw Error('Use somente o banco local descartável de testes.');
const db = require('../middleware/database'),
  uid = randomUUID(),
  sid = randomUUID();
const tomorrow = new Date(Date.now() + 21 * 3600000).toISOString().slice(0, 10);
const user = {
  id: uid,
  nome: 'Dono teste',
  acesso_ok: true,
  plano_pago: true,
  nicho: 'outro',
  slug: 'teste',
  nome_negocio: 'Estúdio de teste',
  config: {
    dias_uteis: '0,1,2,3,4,5,6',
    horarios: '09:00,09:30,10:00,10:30,11:00,12:00,13:00,14:00,15:00,16:00,17:00',
    grade_fim: '18:00',
    pausa_inicio: '12:00',
    pausa_fim: '13:00',
  },
};
const app = express(),
  pub = path.join(__dirname, '../public');
app.use(express.json());
app.use((req, res, next) => {
  if (!req.headers['x-anonymous']) req.session = { userId: uid };
  next();
});
require('../middleware/calendarAssets')(app);
app.use(express.static(pub));
app.get('/auth/me', (_, res) => res.json(user));
app.get('/painel', (_, res) => res.sendFile(path.join(pub, 'painel.html')));
app.use('/negocio', require('../routes/negocio'));
app.use('/servicos', require('../routes/servicos'));
app.use('/funcionarios', require('../routes/funcionarios'));
app.use((_, res) => res.json({}));
async function run() {
  for (const init of [
    db.initDb,
    db.initServicos,
    db.initColunas,
    db.initExtras,
    db.initTrial,
    db.initTokenConfirm,
    db.initFuncionarios,
    db.initPagamentoLocal,
  ])
    await init();
  const sql = (q, params) => db.pool.query(q, params);
  await sql(
    "INSERT INTO usuarios(id,nome,email,senha,nome_negocio,nicho,plano,slug,config) VALUES($1,'Dono','dono@example.org','x','teste','outro','pro','teste',$2)",
    [uid, user.config],
  );
  await sql("INSERT INTO servicos(id,negocio_id,nome,preco,duracao) VALUES($1,$2,'Corte',35,30)", [sid, uid]);
  await sql("INSERT INTO horarios_bloqueados(id,negocio_id,data,horario) VALUES($1,$2,$3,'14:00')", [
    randomUUID(),
    uid,
    tomorrow,
  ]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  let browser, page;
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const anonymous = await fetch(origin + '/negocio/horarios-manual?data=' + tomorrow, {
      headers: { 'x-anonymous': '1' },
    });
    assert.equal(anonymous.status, 401);
    const foreign = await fetch(
      origin + '/negocio/horarios-manual?data=' + tomorrow + '&funcionario_id=' + randomUUID(),
    );
    assert.equal(foreign.status, 400);
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
    const ctx = await browser.newContext({
      viewport: { width: 1350, height: 910 },
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      serviceWorkers: 'block',
    });
    await ctx.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(origin + '/')
        ? route.continue()
        : route.abort(),
    );
    await ctx.addInitScript((id) => localStorage.setItem('agendaok_ob_' + id, 'done'), uid);
    page = await ctx.newPage();
    page.setDefaultTimeout(4700);
    const errors = [];
    page.on('pageerror', (err) => {
      errors.push(err.message);
      console.log('pageerror', err.message);
    });
    const $ = (s) => page.locator(s),
      field = (n) => $('#mn-' + n),
      fill = (n, v) => field(n).fill(v),
      submit = () => $('#m-manual .m-btn-g').click();
    await page.goto(origin + '/painel');
    await page.waitForFunction(() => typeof U !== 'undefined' && U?.slug === 'teste');
    const open = async () => {
      await page.locator('.tb-novo:visible,.tb-lapis:visible').first().click();
      await $('#m-manual.open').waitFor();
    };
    const send = async () => {
      const response = page.waitForResponse((r) => r.url().endsWith('/agendamentos/manual'));
      await submit();
      const res = await response;
      return [res.status(), await res.json()];
    };
    await open();
    const choose = async (h) => {
      await field('hora')
        .locator('option[value="' + h + '"]')
        .waitFor({ state: 'attached' });
      await field('hora').selectOption(h);
    };
    await submit();
    assert.match(await field('error').innerText(), /nome/);
    await fill('nome', '999999');
    await fill('tel', '999999');
    await fill('data', tomorrow);
    await field('data').blur();
    await fill('srv', '999999');
    await fill('valor', '999999');
    await fill('obs', '999999');
    await choose('09:00');
    assert.match(await field('contact').innerText(), /sem telefone/);
    assert.equal(await field('hora').locator('option[value="12:00"],option[value="14:00"]').count(), 0);
    await page.waitForTimeout(280);

    assert.equal((await send())[0], 200);
    await $('#mn-done:visible').waitFor();
    const first = (await sql('SELECT nome,telefone,servico,preco_servico,horario,status FROM agendamentos'))
      .rows;
    assert.deepEqual(first, [
      {
        nome: '999999',
        telefone: '',
        servico: '999999',
        preco_servico: '999999.00',
        horario: '09:00',
        status: 'confirmado',
      },
    ]);
    await $('#mn-done button').first().click();
    await page.waitForFunction((day) => document.getElementById('agenda-date').value === day, tomorrow);
    await $('#agenda-calendar .fc-event-title').filter({ hasText: '999999' }).first().waitFor();
    console.log('Nome, telefone incompleto, serviço, observação, valor e calendário OK');
    await open();
    await fill('nome', 'Teste dois');
    await choose('10:00');
    assert.equal(await field('hora').locator('option[value="09:30"]').count(), 0);
    await fill('srv', 'Corte');
    await choose('11:00');
    assert.equal(Number(await field('valor').inputValue()), 35);
    const taken = await page.evaluate(
      async (data) =>
        (
          await fetch('/negocio/agendamentos/manual', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome: 'Concorrente', data, horario: '11:00' }),
          })
        ).status,
      tomorrow,
    );
    assert.equal(taken, 200);
    assert.equal((await send())[0], 409);
    await page.waitForFunction(() => !document.getElementById('mn-hora').disabled);
    assert.match(await field('error').innerText(), /reservado/);
    assert(
      await field('error').evaluate((e) => {
        const b = e.getBoundingClientRect();
        return b.top >= 0 && b.bottom <= innerHeight;
      }),
    );
    assert.equal(await field('nome').inputValue(), 'Teste dois');
    await choose('10:00');
    await fill('valor', '0');
    assert.equal((await send())[0], 200);
    await $('#mn-done:visible').waitFor();
    assert.equal(
      (await sql("SELECT preco_servico FROM agendamentos WHERE nome='Teste dois'")).rows[0].preco_servico,
      '0.00',
    );
    console.log('Conflito simultâneo, erro visível, serviço e data preservados, valor zero OK');
    await sql("INSERT INTO funcionarios(id,negocio_id,nome) VALUES($1,$2,'Ana'),($3,$2,'Bia')", [
      randomUUID(),
      uid,
      randomUUID(),
    ]);
    await page.setViewportSize({ width: 375, height: 812 });
    await open();
    await fill('nome', 'Teste celular');
    await fill('tel', '(32) 98765-4321');
    await field('prof').waitFor();
    await submit();
    assert.match(await field('error').innerText(), /profissional/);
    await field('prof').selectOption({ label: 'Ana' });
    await choose('16:00');
    await page.waitForTimeout(250);

    assert(await field('form').evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    await field('form').evaluate((f) => {
      f.requestSubmit();
      f.requestSubmit();
    });
    await $('#mn-done:visible').waitFor();
    const clients = await sql("SELECT telefone,funcionario_id FROM agendamentos WHERE nome='Teste celular'");
    assert.equal(clients.rowCount, 1);
    assert.equal(clients.rows[0].telefone, '(32) 98765-4321');
    assert(clients.rows[0].funcionario_id);
    await open();
    await field('prof').waitFor();
    await field('prof').selectOption({ label: 'Ana' });
    await choose('17:00');
    assert.equal(await field('hora').locator('option[value="16:00"]').count(), 0);
    await field('prof').selectOption({ label: 'Bia' });
    await choose('16:00');
    await fill('nome', 'Sem contato');
    await field('data').fill(tomorrow);
    await field('data').blur();
    await choose('16:00');
    assert.equal((await send())[0], 200);
    await $('#mn-done:visible').waitFor();
    assert.equal(
      (await sql("SELECT telefone FROM agendamentos WHERE nome='Sem contato'")).rows[0].telefone,
      '',
    );
    assert.equal(errors.length, 0);
    console.log('Celular, equipe, telefone e proteção contra duplo envio OK');
  } finally {
    await browser?.close();
    server.close();
  }
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.pool.end());
