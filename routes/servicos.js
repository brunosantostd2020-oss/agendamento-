const express = require('express');
const router  = express.Router();
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../middleware/database');
const { requireAuth } = require('../middleware/auth');
const {withBookingLock,BookingError,hojeBR}=require('../middleware/agenda');

// GET /servicos — listar serviços do negócio
router.get('/', requireAuth, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT * FROM servicos WHERE negocio_id=$1 AND ativo=true ORDER BY ordem ASC, criado_em ASC',
      [req.session.userId]
    );
    res.json({ servicos: r.rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// POST /servicos — criar serviço
router.post('/', requireAuth, async (req, res) => {
  const { nome, preco, duracao, descricao } = req.body;
  if (typeof nome!=='string'||!nome.trim()||!Number.isInteger(Number(duracao||60))||Number(duracao||60)<1||Number(duracao||60)>1440) return res.status(400).json({ erro: 'Nome ou duração do serviço inválidos.' });
  try {
    const agora = new Date().toLocaleString('pt-BR');
    const id = uuidv4();
    await pool.query(
      'INSERT INTO servicos (id, negocio_id, nome, preco, duracao, descricao, ativo, criado_em) VALUES ($1,$2,$3,$4,$5,$6,true,$7)',
      [id, req.session.userId, nome.trim(), preco || null, duracao || 60, descricao || '', agora]
    );
    res.status(201).json({ sucesso: true, id });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// PATCH /servicos/:id — editar serviço
router.patch('/:id', requireAuth, async (req, res) => {
  const { nome, preco, duracao, descricao } = req.body;
  try {
    const d=Number(duracao||60),uid=req.session.userId;
    if(typeof nome!=='string'||!nome.trim()||!Number.isInteger(d)||d<1||d>1440)return res.status(400).json({erro:'Nome ou duração inválidos.'});
    await withBookingLock(uid,async client=>{
      const old=(await client.query('SELECT duracao FROM servicos WHERE id=$1 AND negocio_id=$2',[req.params.id,uid])).rows[0];
      if(!old)throw new BookingError('Serviço não encontrado.',404);
      if(Number(old.duracao)!==d){
        const pending=(await client.query("SELECT 1 FROM agendamentos WHERE negocio_id=$1 AND servico_id=$2 AND data >= $3 AND status IN ('pendente','confirmado','reagendado') LIMIT 1",[uid,req.params.id,hojeBR()])).rowCount;
        if(pending)throw new BookingError('Existem reservas futuras com este serviço. Crie outro serviço com a nova duração ou reorganize as reservas.');
      }
      await client.query('UPDATE servicos SET nome=$1, preco=$2, duracao=$3, descricao=$4 WHERE id=$5 AND negocio_id=$6',[nome.trim(),preco??null,d,descricao||'',req.params.id,uid]);
    });
    res.json({ sucesso: true });
  } catch(e) { res.status(e.status||500).json({erro:e.status?e.message:'Erro interno.'}); }
});

// DELETE /servicos/:id — remover serviço
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    await withBookingLock(req.session.userId,client=>client.query('UPDATE servicos SET ativo=false WHERE id=$1 AND negocio_id=$2',[req.params.id,req.session.userId]));
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /servicos/publico/:slug — serviços públicos de um negócio
router.get('/publico/:slug', async (req, res) => {
  try {
    const u = await pool.query('SELECT id FROM usuarios WHERE slug=$1 AND ativo=true', [req.params.slug]);
    if (!u.rows.length) return res.status(404).json({ erro: 'Negócio não encontrado.' });
    const r = await pool.query(
      'SELECT id, nome, preco, duracao, descricao FROM servicos WHERE negocio_id=$1 AND ativo=true ORDER BY ordem ASC, criado_em ASC',
      [u.rows[0].id]
    );
    res.json({ servicos: r.rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

module.exports = router;
