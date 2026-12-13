const express = require('express');
const router  = express.Router();
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../middleware/database');
const { requireAuth } = require('../middleware/auth');
const { withBookingLock, checkBooking, BookingError } = require('../middleware/agenda');

// ── FILTRO DE PERÍODO ─────────────────────────────────────────
// Aceita ?de=YYYY-MM-DD&ate=YYYY-MM-DD (semana/quinzena/intervalo livre)
// ou ?mes=YYYY-MM (comportamento original). startIdx = nº do primeiro placeholder.
function filtroPeriodo(query, startIdx) {
  const okDia = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  const { mes, de, ate } = query;
  if (okDia(de) && okDia(ate)) {
    return { sql: `data >= $${startIdx} AND data <= $${startIdx + 1}`, params: [de, ate], label: `${de} a ${ate}` };
  }
  const periodo = /^\d{4}-\d{2}$/.test(mes || '') ? mes : new Date().toISOString().slice(0, 7);
  return { sql: `data LIKE $${startIdx}`, params: [periodo + '%'], label: periodo };
}

// ── RESUMO GERAL (DEVE vir ANTES de /:id para não conflitar) ──
// GET /funcionarios/resumo/mes?mes=2026-06  ou  ?de=2026-06-08&ate=2026-06-14
router.get('/resumo/mes', requireAuth, async (req, res) => {
  try {
    const f2 = filtroPeriodo(req.query, 2); // placeholders a partir de $2
    const f3 = filtroPeriodo(req.query, 3); // a partir de $3 (query com funcionário)

    const funcs = (await pool.query(
      'SELECT * FROM funcionarios WHERE negocio_id=$1 AND ativo=true ORDER BY nome ASC',
      [req.session.userId]
    )).rows;

    const totGeralRow = (await pool.query(
      `SELECT COALESCE(SUM(preco_servico),0) AS total
       FROM agendamentos
       WHERE negocio_id=$1 AND status='concluido' AND ${f2.sql} AND preco_servico IS NOT NULL`,
      [req.session.userId, ...f2.params]
    )).rows[0];

    const semFuncRow = (await pool.query(
      `SELECT COUNT(*) AS qtd, COALESCE(SUM(preco_servico),0) AS total
       FROM agendamentos
       WHERE negocio_id=$1 AND status='concluido' AND ${f2.sql} AND funcionario_id IS NULL`,
      [req.session.userId, ...f2.params]
    )).rows[0];

    const resumos = await Promise.all(funcs.map(async f => {
      const ags = (await pool.query(
        `SELECT * FROM agendamentos
         WHERE negocio_id=$1 AND funcionario_id=$2
         AND status='concluido' AND ${f3.sql}`,
        [req.session.userId, f.id, ...f3.params]
      )).rows;
      const bruto       = ags.reduce((s,a) => s + parseFloat(a.preco_servico||0), 0);
      const comissao    = bruto * (parseFloat(f.comissao_pct)||0) / 100;
      const total_a_pagar = parseFloat(f.salario_fixo||0) + comissao;
      return {
        id: f.id, nome: f.nome, cargo: f.cargo, cor: f.cor,
        atendimentos: ags.length, total_bruto: bruto,
        comissao_pct: f.comissao_pct, comissao_valor: comissao,
        salario_fixo: f.salario_fixo, total_a_pagar,
      };
    }));

    res.json({
      periodo: f2.label,
      total_estabelecimento: parseFloat(totGeralRow.total),
      total_folha:           resumos.reduce((s,r) => s + r.total_a_pagar, 0),
      total_comissoes:       resumos.reduce((s,r) => s + r.comissao_valor, 0),
      sem_funcionario: { qtd: parseInt(semFuncRow.qtd), total: parseFloat(semFuncRow.total) },
      funcionarios: resumos,
    });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ── LISTAR ────────────────────────────────────────────────────
router.get('/', requireAuth, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT * FROM funcionarios WHERE negocio_id=$1 ORDER BY nome ASC',
      [req.session.userId]
    );
    res.json({ funcionarios: r.rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ── CRIAR ─────────────────────────────────────────────────────
router.post('/', requireAuth, async (req, res) => {
  const { nome, cargo, telefone, email, salario_fixo, comissao_pct, cor } = req.body;
  if (!nome) return res.status(400).json({ erro: 'Nome obrigatório.' });
  try {
    const agora = new Date().toLocaleString('pt-BR');
    const id    = uuidv4();
    await pool.query(
      `INSERT INTO funcionarios (id,negocio_id,nome,cargo,telefone,email,salario_fixo,comissao_pct,ativo,cor,criado_em,atualizado_em)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$10)`,
      [id, req.session.userId, nome.trim(), cargo||'', telefone||'', email||'',
       parseFloat(salario_fixo)||0, parseFloat(comissao_pct)||0, cor||'#00d084', agora]
    );
    const novo = (await pool.query('SELECT * FROM funcionarios WHERE id=$1', [id])).rows[0];
    res.status(201).json({ sucesso: true, funcionario: novo });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ── VINCULAR AGENDAMENTO (estático, ANTES de /:id) ────────────
router.patch('/agendamento/:agId/vincular', requireAuth, async (req, res) => {
  const { funcionario_id } = req.body;
  try {
    const uid = req.session.userId;
    await withBookingLock(uid, async client => {
      const ag = (await client.query('SELECT * FROM agendamentos WHERE id=$1 AND negocio_id=$2 FOR UPDATE',[req.params.agId,uid])).rows[0];
      if(!ag) throw new BookingError('Agendamento não encontrado.',404);
      if(funcionario_id) {
        const f = (await client.query('SELECT id FROM funcionarios WHERE id=$1 AND negocio_id=$2 AND ativo=true',[funcionario_id,uid])).rows[0];
        if(!f) throw new BookingError('Profissional indisponível.',400);
      }
      if(['pendente','confirmado','reagendado'].includes(ag.status)) await checkBooking(client,{negocioId:uid,data:ag.data,horario:ag.horario,funcionarioId:funcionario_id,servicoId:ag.servico_id,ignoreId:ag.id});
      await client.query('UPDATE agendamentos SET funcionario_id=$1 WHERE id=$2 AND negocio_id=$3',[funcionario_id||null,ag.id,uid]);
    });
    res.json({ sucesso: true });
  } catch(e) { res.status(e.status||500).json({erro:e.status?e.message:'Erro interno.'}); }
});

// ── RELATÓRIO DE COMISSÃO (/:id/comissao — estático antes de /:id) ──
// GET /funcionarios/:id/comissao?mes=2026-06  ou  ?de=...&ate=...
router.get('/:id/comissao', requireAuth, async (req, res) => {
  try {
    const f3 = filtroPeriodo(req.query, 3);
    const func = (await pool.query(
      'SELECT * FROM funcionarios WHERE id=$1 AND negocio_id=$2',
      [req.params.id, req.session.userId]
    )).rows[0];
    if (!func) return res.status(404).json({ erro: 'Funcionário não encontrado.' });

    const ags = (await pool.query(
      `SELECT * FROM agendamentos
       WHERE negocio_id=$1 AND funcionario_id=$2
       AND status='concluido' AND ${f3.sql}`,
      [req.session.userId, req.params.id, ...f3.params]
    )).rows;

    const totalBruto    = ags.reduce((s,a) => s + parseFloat(a.preco_servico||0), 0);
    const comissaoValor = totalBruto * (parseFloat(func.comissao_pct)||0) / 100;
    const totalAPagar   = parseFloat(func.salario_fixo||0) + comissaoValor;

    res.json({
      funcionario: func, periodo: f3.label,
      atendimentos: ags.length, total_bruto: totalBruto,
      comissao_pct: func.comissao_pct, comissao_valor: comissaoValor,
      salario_fixo: func.salario_fixo, total_a_pagar: totalAPagar,
      agendamentos: ags,
    });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ── EDITAR ────────────────────────────────────────────────────
router.patch('/:id', requireAuth, async (req, res) => {
  const { nome, cargo, telefone, email, salario_fixo, comissao_pct, cor, ativo } = req.body;
  if (!nome) return res.status(400).json({ erro: 'Nome obrigatório.' });
  try {
    const agora = new Date().toLocaleString('pt-BR');
    const r = await pool.query(
      `UPDATE funcionarios SET
        nome=$1, cargo=$2, telefone=$3, email=$4,
        salario_fixo=$5, comissao_pct=$6, cor=$7, ativo=$8, atualizado_em=$9
       WHERE id=$10 AND negocio_id=$11`,
      [nome.trim(), cargo||'', telefone||'', email||'',
       parseFloat(salario_fixo)||0, parseFloat(comissao_pct)||0,
       cor||'#00d084', ativo !== false, agora,
       req.params.id, req.session.userId]
    );
    if (r.rowCount === 0) return res.status(404).json({ erro: 'Funcionário não encontrado.' });
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ── EXCLUIR ───────────────────────────────────────────────────
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM funcionarios WHERE id=$1 AND negocio_id=$2',
      [req.params.id, req.session.userId]
    );
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

module.exports = router;
