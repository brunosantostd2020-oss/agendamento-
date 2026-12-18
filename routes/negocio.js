const express = require('express');

// Data de hoje no fuso de Brasília (UTC-3)
function hojeBC() {
  const agora = new Date();
  const br = new Date(agora.getTime() - 3*60*60*1000);
  return br.toISOString().split('T')[0];
}
const hojeFunc = hojeBC;
const router  = express.Router();
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../middleware/database');
const { requireAuth } = require('../middleware/auth');
const nodemailer = require('nodemailer');
const { withBookingLock, checkBooking, BookingError, buscarOcupacoes, contarProfissionais, temConflito, minutos } = require('../middleware/agenda');
const { validDate, normalizeTime, previousMonth, blockWindow, overlap, slotRule, grid, duration } = require('../middleware/agendaRules');

// GET /negocio/painel
router.get('/painel', requireAuth, async (req, res) => {
  try {
    const u = (await pool.query('SELECT * FROM usuarios WHERE id = $1', [req.session.userId])).rows[0];
    if (!u) return res.status(404).json({ erro: 'Usuário não encontrado.' });

    const hoje     = hojeFunc();
    const mesAtual = hoje.slice(0, 7);

    const total      = +(await pool.query('SELECT COUNT(*) FROM agendamentos WHERE negocio_id=$1 AND data LIKE $2', [u.id, mesAtual + '%'])).rows[0].count;
    const pendentes  = +(await pool.query(`SELECT COUNT(*) FROM agendamentos WHERE negocio_id=$1 AND status='pendente'`, [u.id])).rows[0].count;
    const confirmados= +(await pool.query(`SELECT COUNT(*) FROM agendamentos WHERE negocio_id=$1 AND status='confirmado'`, [u.id])).rows[0].count;
    const concluidos = +(await pool.query(`SELECT COUNT(*) FROM agendamentos WHERE negocio_id=$1 AND status='concluido'`, [u.id])).rows[0].count;
    const hojeCount  = +(await pool.query('SELECT COUNT(*) FROM agendamentos WHERE negocio_id=$1 AND data=$2', [u.id, hoje])).rows[0].count;

    // Faturamento do mês (apenas concluídos com preço)
    const fatR = await pool.query(
      `SELECT COALESCE(SUM(preco_servico),0) as total FROM agendamentos WHERE negocio_id=$1 AND status='concluido' AND data LIKE $2 AND preco_servico IS NOT NULL`,
      [u.id, mesAtual + '%']
    );
    const faturamento = parseFloat(fatR.rows[0].total) || null;

    // Faturamento do mês anterior, para comparação real no dashboard
    const mesAnterior = previousMonth(hoje);
    const fatAntR = await pool.query(
      `SELECT COALESCE(SUM(preco_servico),0) as total FROM agendamentos WHERE negocio_id=$1 AND status='concluido' AND data LIKE $2 AND preco_servico IS NOT NULL`,
      [u.id, mesAnterior + '%']
    );
    const faturamentoMesAnterior = parseFloat(fatAntR.rows[0].total) || 0;

    const totalMesAntR = await pool.query(
      'SELECT COUNT(*) FROM agendamentos WHERE negocio_id=$1 AND data LIKE $2', [u.id, mesAnterior + '%']
    );
    const totalMesAnterior = +totalMesAntR.rows[0].count;

    res.json({ usuario: u, stats: { total, pendentes, confirmados, concluidos, hoje: hojeCount, faturamento, faturamentoMesAnterior, totalMesAnterior } });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /negocio/agendamentos
router.get('/agendamentos', requireAuth, async (req, res) => {
  try {
    const { status } = req.query;
    let sql = 'SELECT a.*, f.nome AS funcionario_nome FROM agendamentos a LEFT JOIN funcionarios f ON f.id = a.funcionario_id WHERE a.negocio_id=$1';
    const params = [req.session.userId];
    if (status && status !== 'todos') { sql += ' AND a.status=$2'; params.push(status); }
    // Limitar a 500 por performance se não houver filtro
    sql += ' ORDER BY a.data DESC, a.horario ASC LIMIT 500';
    const r = await pool.query(sql, params);
    res.json({ agendamentos: r.rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// Calendar loads the actual visible interval rather than the latest 500 rows.
router.get('/agenda-calendario',requireAuth,async(req,res)=>{
 const {inicio,fim}=req.query;
 if(!validDate(inicio)||!validDate(fim)||fim<=inicio||(Date.parse(fim)-Date.parse(inicio))/86400000>93)return res.status(400).json({erro:'Período inválido.'});
 try{
 const uid=req.session.userId;
 const [ags,blocks,user]=await Promise.all([
  pool.query(`SELECT a.*, f.nome AS funcionario_nome, s.duracao AS duracao
  FROM agendamentos a LEFT JOIN funcionarios f ON f.id=a.funcionario_id AND f.negocio_id=a.negocio_id
  LEFT JOIN servicos s ON s.id=a.servico_id AND s.negocio_id=a.negocio_id
  WHERE a.negocio_id=$1 AND a.data >= $2 AND a.data < $3 ORDER BY a.data,a.horario`,[uid,inicio,fim]),
  pool.query('SELECT id,data,horario,motivo FROM horarios_bloqueados WHERE negocio_id=$1 AND data >= $2 AND data < $3 ORDER BY data,horario',[uid,inicio,fim]),
  pool.query('SELECT config FROM usuarios WHERE id=$1',[uid])
 ]);
 const config=user.rows[0]?.config||{};
 const bloqueios=blocks.rows.map(b=>({...b,janela:blockWindow(b.horario,config)})).filter(b=>b.janela);
 res.set('Cache-Control','no-store');res.json({agendamentos:ags.rows,bloqueios});
 }catch(e){console.error('Calendário:',e.message);res.status(500).json({erro:'Não foi possível carregar o calendário.'});}
});

// Owner confirms a real attendance independently of automatic status transitions.
router.get('/agendamentos/:id/presenca',requireAuth,async(req,res)=>{try{await require('../middleware/clientExperience').initialize();const row=(await pool.query("SELECT a.status,a.data,a.horario,j.checkin_em,j.checkin_horario,j.validado_em FROM agendamentos a LEFT JOIN cliente_jornada j ON j.agendamento_id=a.id WHERE a.id=$1 AND a.negocio_id=$2",[req.params.id,req.session.userId])).rows[0];if(!row)return res.status(404).json({erro:'Reserva não encontrada.'});res.json({checkin:!!row.checkin_em&&row.checkin_horario===row.data+'T'+row.horario,validado:!!row.validado_em,status:row.status})}catch{res.status(500).json({erro:'Presença indisponível.'})}});
router.post('/agendamentos/:id/presenca',requireAuth,async(req,res)=>{try{await require('../middleware/clientExperience').initialize();await withBookingLock(req.session.userId,async client=>{const a=(await client.query('SELECT * FROM agendamentos WHERE id=$1 AND negocio_id=$2 FOR UPDATE',[req.params.id,req.session.userId])).rows[0];if(!a)throw new BookingError('Reserva não encontrada.',404);if(a.status!=='concluido'||require('../middleware/clientExperienceRules').schedule(a.data,a.horario)>Date.now())throw new BookingError('Conclua o atendimento realizado antes de validar a presença.');await client.query('INSERT INTO cliente_jornada(agendamento_id,fidelidade_id,validado_em) VALUES($1,$1,now()) ON CONFLICT(agendamento_id) DO UPDATE SET validado_em=COALESCE(cliente_jornada.validado_em,now())',[a.id]);});res.json({sucesso:true})}catch(e){res.status(e.status||500).json({erro:e.status?e.message:'Erro ao validar presença.'})}});
 // GET /negocio/agendamentos/hoje
router.get('/agendamentos/hoje', requireAuth, async (req, res) => {
  try {
    const hoje = hojeFunc();
    const r = await pool.query(
      'SELECT a.*, f.nome AS funcionario_nome FROM agendamentos a LEFT JOIN funcionarios f ON f.id = a.funcionario_id WHERE a.negocio_id=$1 AND a.data=$2 ORDER BY a.horario ASC',
      [req.session.userId, hoje]
    );
    res.json({ agendamentos: r.rows, data: hoje });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /negocio/aniversariantes-hoje — clientes com "nasc:AAAA-MM-DD" nas observações
// que fazem aniversário hoje (mesmo dado usado pelo job automático de parabéns)
router.get('/aniversariantes-hoje', requireAuth, async (req, res) => {
  try {
    const hoje    = hojeFunc();
    const mesDia  = hoje.slice(5); // MM-DD
    const { rows } = await pool.query(`
      SELECT DISTINCT nome, telefone
      FROM agendamentos
      WHERE negocio_id = $1
        AND obs LIKE '%nasc:%'
        AND SUBSTRING(obs FROM 'nasc:([0-9]{4}-[0-9]{2}-[0-9]{2})') IS NOT NULL
        AND SUBSTRING(SUBSTRING(obs FROM 'nasc:([0-9]{4}-[0-9]{2}-[0-9]{2})'), 6) = $2
    `, [req.session.userId, mesDia]);
    res.json({ aniversariantes: rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /negocio/clientes — lista de clientes com histórico de visitas
router.get('/clientes', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;

    // data é TEXT (YYYY-MM-DD) — usar comparação textual que funciona nesse formato
    const { rows } = await pool.query(`
      SELECT
        nome,
        telefone,
        email,
        COUNT(*)::int                                     AS total_agendamentos,
        COUNT(*) FILTER (WHERE status = 'concluido')::int AS visitas_concluidas,
        COUNT(*) FILTER (
          WHERE status = 'cancelado'
            AND data < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD')
        )::int AS cancelamentos,
        COUNT(*) FILTER (
          WHERE status IN ('pendente','confirmado')
            AND data < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD')
        )::int AS nao_apareceu,
        MAX(data) AS ultima_visita,
        (array_agg(horario ORDER BY data DESC, horario DESC))[1] AS ultimo_horario,
        COALESCE(SUM(
          CASE WHEN status = 'concluido' AND preco_servico IS NOT NULL
               THEN preco_servico ELSE 0 END
        ), 0) AS total_gasto,
        CASE WHEN MAX(data) IS NOT NULL THEN (CURRENT_DATE - TO_DATE(MAX(data), 'YYYY-MM-DD'))::int ELSE NULL END AS dias_ausente
      FROM agendamentos
      WHERE negocio_id = $1
        AND nome IS NOT NULL
        AND TRIM(nome) != ''
      GROUP BY nome, telefone, email
      ORDER BY MAX(data) DESC NULLS LAST
    `, [userId]);

    res.json({ clientes: rows });
  } catch(e) {
    console.error('Erro /clientes:', e.message);
    res.status(500).json({ erro: e.message });
  }
});

// A agenda do dono não tem a antecedência mínima de 30 min do site público.
// A gravação ainda valida o horário com a trava do estabelecimento.
router.get('/horarios-manual', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { data, funcionario_id: prof, servico_id: srv } = req.query;
  const uid = req.session.userId;
  const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  if (!validDate(data) || [srv, prof].some(v => v !== undefined && (typeof v !== 'string' || !uuid.test(v)))) {
    return res.status(400).json({ erro: 'Confira data, serviço e profissional.' });
  }
  try {
    const [user, blocks, ocupacoes, numProfs, service, staff] = await Promise.all([
      pool.query('SELECT config FROM usuarios WHERE id=$1 AND ativo=true', [uid]),
      pool.query('SELECT horario FROM horarios_bloqueados WHERE negocio_id=$1 AND data=$2', [uid,data]),
      buscarOcupacoes(uid, data), contarProfissionais(uid, pool),
      srv && pool.query('SELECT duracao FROM servicos WHERE id=$1 AND negocio_id=$2 AND ativo=true', [srv,uid]),
      prof && pool.query('SELECT 1 FROM funcionarios WHERE id=$1 AND negocio_id=$2 AND ativo=true', [prof,uid])
    ]);
    if (!user.rowCount) return res.status(404).json({ erro: 'Estabelecimento indisponível.' });
    if (srv && !service.rowCount) return res.status(400).json({ erro: 'Serviço indisponível.' });
    if ((numProfs && !prof) || (prof && !staff.rowCount)) return res.status(400).json({ erro: 'Selecione um profissional ativo.' });
    const config = user.rows[0].config || {};
    const blocked = blocks.rows.map(row => row.horario);
    const dur = duration(srv && service.rows[0].duracao);
    const now = Date.now();
    const slots = grid(config);
    const horarios = slots.filter(time => !slotRule(config, data, time, blocked, dur, {now}) &&
      !temConflito({ini:minutos(time),dur,funcionarioId:prof,ocupacoes,numProfs,intervalo:config.intervalo}));
    res.json({ horarios, duracao:dur, semGrade: !slots.length });
  } catch (e) {
    res.status(500).json({ erro: 'Não foi possível consultar os horários.' });
  }
});

// Um número curto também pode servir de referência no balcão.
function validContact(raw) {
  return typeof raw === 'string' && /^[0-9+(). /-]*$/.test(raw.trim());
}

// POST /negocio/agendamentos/manual — agendamento manual pelo dono (sem exigir telefone)
router.post('/agendamentos/manual', requireAuth, async (req, res) => {
  let { nome, telefone, data, horario, servico, servico_id, preco_servico, obs, funcionario_id } = req.body || {};
  const completedManual = req.body?.realizado === true;
  if (!validContact(telefone ?? '')) return res.status(400).json({erro:'Confira os caracteres do telefone.'});
  if (typeof nome !== 'string' || !nome.trim() || !validDate(data) || !(horario = normalizeTime(horario)))
    return res.status(400).json({ erro: 'Nome, data e horário são obrigatórios.' });
  try {
    const uid = req.session.userId;
    const u   = (await pool.query('SELECT * FROM usuarios WHERE id=$1', [uid])).rows[0];
    if (!u) return res.status(404).json({ erro: 'Usuário não encontrado.' });

    const { v4: uuidv4 } = require('uuid');
    const agId   = uuidv4();
    const tokenC = uuidv4().replace(/-/g,'');
    const tokenA = uuidv4().replace(/-/g,'');
    const tokenCF= uuidv4().replace(/-/g,'');
    const agora  = new Date().toLocaleString('pt-BR');

    await withBookingLock(uid, async client => {
      await checkBooking(client,{negocioId:uid,data,horario,funcionarioId:funcionario_id,servicoId:servico_id,requireProfessional:true,completedManual});
      await client.query(
      `INSERT INTO agendamentos
        (id,negocio_id,negocio_slug,nome,email,telefone,servico,servico_id,preco_servico,obs,
         data,horario,status,token_cancel,token_avalia,token_confirm,funcionario_id,criado_em,atualizado_em)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$18,$13,$14,$15,$16,$17,$17)`,
      [agId, uid, u.slug, nome.trim(), '', (telefone||'').trim(),
       servico||'', servico_id||null, preco_servico != null && preco_servico !== '' ? parseFloat(preco_servico) : null,
       obs||'', data, horario, tokenC, tokenA, tokenCF, funcionario_id||null, agora, completedManual ? 'concluido' : 'confirmado']
      );
    });

    res.json({ sucesso: true, id: agId });
  } catch(e) {
    if(e.status) return res.status(e.status).json({erro:e.message});
    console.error('Erro agendamento manual:', e.message);
    res.status(500).json({ erro: 'Erro interno.' });
  }
});

// PATCH /negocio/agendamentos/:id/status
router.patch('/agendamentos/:id/status', requireAuth, async (req, res) => {
  const { status, obs, servico_concluido, preco_concluido, funcionario_id, telefone } = req.body;
  if(telefone !== undefined && !validContact(telefone)) return res.status(400).json({erro:'Confira os caracteres do telefone.'});
  const statusValidos = ['pendente','confirmado','cancelado','concluido','reagendado'];
  if (!statusValidos.includes(status)) return res.status(400).json({ erro: 'Status inválido.' });
  try {
    await withBookingLock(req.session.userId,async client=>{
    const current=(await client.query('SELECT * FROM agendamentos WHERE id=$1 AND negocio_id=$2 FOR UPDATE',[req.params.id,req.session.userId])).rows[0];
    if(!current)throw new BookingError('Agendamento não encontrado.',404);
    if(['pendente','confirmado','reagendado'].includes(status)&&!['pendente','confirmado','reagendado'].includes(current.status))await checkBooking(client,{negocioId:req.session.userId,data:current.data,horario:current.horario,funcionarioId:current.funcionario_id,servicoId:current.servico_id,ignoreId:current.id,requireProfessional:true});
    const agora = new Date().toLocaleString('pt-BR');
    if (telefone !== undefined) await client.query(
      'UPDATE agendamentos SET telefone=$1 WHERE id=$2 AND negocio_id=$3',
      [telefone.trim(),req.params.id,req.session.userId]);
    // Se concluído, atualiza também servico e preco_servico
    if (status === 'concluido' && servico_concluido) {
      await client.query(
        `UPDATE agendamentos SET status=$1, obs=$2, atualizado_em=$3,
         servico=$4, preco_servico=$5
         WHERE id=$6 AND negocio_id=$7`,
        [status, obs||'', agora, servico_concluido,
         preco_concluido ? parseFloat(preco_concluido) : null,
         req.params.id, req.session.userId]
      );
    } else {
      await client.query(
        'UPDATE agendamentos SET status=$1, obs=$2, atualizado_em=$3 WHERE id=$4 AND negocio_id=$5',
        [status, obs||'', agora, req.params.id, req.session.userId]
      );
    }
    });
    res.json({ sucesso: true });
  } catch(e) { res.status(e.status||500).json({ erro: e.status?e.message:'Erro interno.' }); }
});

// PATCH /negocio/agendamentos/:id/reagendar — dono move data/horário
router.patch('/agendamentos/:id/reagendar', requireAuth, async (req, res) => {
  const data = req.body?.data;
  const horario = normalizeTime(req.body?.horario);
  if (!validDate(data) || !horario) return res.status(400).json({erro:'Data ou horário inválido.'});
  const uid = req.session.userId;
  try {
    await withBookingLock(uid, async client => {
      const ag = (await client.query('SELECT * FROM agendamentos WHERE id=$1 AND negocio_id=$2 FOR UPDATE',[req.params.id,uid])).rows[0];
      if (!ag) throw new BookingError('Agendamento não encontrado.',404);
      if (!['pendente','confirmado','reagendado'].includes(ag.status)) throw new BookingError('Somente reservas ativas podem ser movidas.');
      await checkBooking(client,{negocioId:uid,data,horario,funcionarioId:ag.funcionario_id,servicoId:ag.servico_id,ignoreId:ag.id});
      await client.query('UPDATE agendamentos SET data=$1, horario=$2, atualizado_em=$3 WHERE id=$4 AND negocio_id=$5',[data,horario,new Date().toLocaleString('pt-BR'),ag.id,uid]);
    });
    res.json({sucesso:true});
  } catch(e) { res.status(e.status||500).json({erro:e.status?e.message:'Erro interno.'}); }
});

// DELETE /negocio/agendamentos/:id
router.delete('/agendamentos/:id', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM agendamentos WHERE id=$1 AND negocio_id=$2', [req.params.id, req.session.userId]);
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /negocio/buscar?q=termo — busca global
router.get('/buscar', requireAuth, async (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json({ agendamentos: [], clientes: [] });
  try {
    const like = `%${q}%`;
    const uid  = req.session.userId;

    // Buscar agendamentos recentes que coincidem
    const ags = await pool.query(`
      SELECT id, nome, telefone, servico, data, horario, status
      FROM agendamentos
      WHERE negocio_id = $1
        AND (LOWER(nome) LIKE LOWER($2) OR LOWER(servico) LIKE LOWER($2) OR telefone LIKE $2)
      ORDER BY data DESC LIMIT 6
    `, [uid, like]);

    // Buscar clientes únicos
    const clis = await pool.query(`
      SELECT DISTINCT nome, telefone,
        COUNT(*) AS visitas,
        MAX(data) AS ultima
      FROM agendamentos
      WHERE negocio_id = $1
        AND (LOWER(nome) LIKE LOWER($2) OR telefone LIKE $2)
      GROUP BY nome, telefone
      ORDER BY MAX(data) DESC LIMIT 4
    `, [uid, like]);

    res.json({ agendamentos: ags.rows, clientes: clis.rows });
  } catch(e) {
    res.json({ agendamentos: [], clientes: [] });
  }
});

// GET /negocio/clientes/:telefone/historico — histórico completo
router.get('/clientes/:telefone/historico', requireAuth, async (req, res) => {
  try {
    const tel = decodeURIComponent(req.params.telefone);
    const r = await pool.query(`
      SELECT id, nome, data, horario, servico, status, preco_servico, obs
      FROM agendamentos
      WHERE negocio_id = $1 AND telefone = $2
      ORDER BY data DESC, horario DESC
      LIMIT 50
    `, [req.session.userId, tel]);
    res.json({ historico: r.rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /negocio/config
router.get('/config', requireAuth, async (req, res) => {
  try {
    const r = await pool.query('SELECT config FROM usuarios WHERE id=$1', [req.session.userId]);
    res.json(r.rows[0]?.config || {});
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// PATCH /negocio/config
router.patch('/config', requireAuth, async (req, res) => {
  try {
    const result=await withBookingLock(req.session.userId,async client=>{
    const r   = await client.query('SELECT config, nome_negocio FROM usuarios WHERE id=$1', [req.session.userId]);
    const u   = r.rows[0];
    if(!u)return res.status(404).json({erro:'Usuário não encontrado.'});
    const cfg = { ...u.config };

    const campos = ['horarios','dias_uteis','telefone','descricao','cor','email_negocio','email_senha','endereco','instagram','intervalo','msg_confirmacao','pix_chave','pix_nome','pausa_inicio','pausa_fim','grade_fim','grade_passo','logo_url','capa_url'];
    const body=req.body||{};
    for(const c of campos){if(body[c]!==undefined){if(typeof body[c]!=='string'&&!(c==='intervalo'&&typeof body[c]==='number'))return res.status(400).json({erro:'Configuração inválida: '+c});cfg[c]=body[c];}}
    for(const key of ['logo_url','capa_url'])if(body[key]!==undefined){const url=require('../middleware/storefrontRules').photoUrl(body[key]);if(url===null)return res.status(400).json({erro:'Informe um link HTTPS válido para a imagem.'});cfg[key]=url;}
    if(body.horarios!==undefined){
      try{cfg.horarios=require('../public/config-agenda').normalizeSlots(body.horarios).join(',');}catch(e){return res.status(400).json({erro:e.message});}
    }
    if(body.dias_uteis!==undefined&&!/^[0-6](,[0-6])*$/.test(body.dias_uteis))return res.status(400).json({erro:'Selecione dias válidos.'});
    if(body.cor!==undefined&&!/^#[0-9a-f]{6}$/i.test(body.cor))return res.status(400).json({erro:'Cor inválida.'});
    if(body.intervalo!==undefined&&![0,5,10,15,20,30].includes(Number(body.intervalo)))return res.status(400).json({erro:'Intervalo inválido.'});
    if(body.nome_negocio!==undefined&&(typeof body.nome_negocio!=='string'||!body.nome_negocio.trim()||body.nome_negocio.length>120))return res.status(400).json({erro:'Nome do estabelecimento inválido.'});
    const nomeNegocio = body.nome_negocio?.trim() || u.nome_negocio;
    if((cfg.pausa_inicio||cfg.pausa_fim)&&(!normalizeTime(cfg.pausa_inicio)||!normalizeTime(cfg.pausa_fim)||cfg.pausa_inicio>=cfg.pausa_fim))return res.status(400).json({erro:'Pausa inválida.'});
    if(cfg.grade_fim&&!normalizeTime(cfg.grade_fim))return res.status(400).json({erro:'Fechamento inválido.'});
    if(cfg.grade_passo&&!['15','20','30','45','60'].includes(String(cfg.grade_passo)))return res.status(400).json({erro:'Frequência inválida.'});
    await client.query('UPDATE usuarios SET config=$1, nome_negocio=$2 WHERE id=$3', [JSON.stringify(cfg), nomeNegocio, req.session.userId]);
    return true;
    });
    if(!result||res.headersSent)return;
    // Limpar cache do /auth/me para refletir novas configs
    try {
      const authRouter = require('./auth');
      if (authRouter.clearMeCache) authRouter.clearMeCache(req.session.userId);
    } catch(e) {}
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// POST /negocio/testar-email
router.post('/testar-email', requireAuth, async (req, res) => {
  const { email, senha } = req.body;
  if (!email || !senha) return res.status(400).json({ erro: 'E-mail e senha obrigatórios.' });
  try {
    const u = (await pool.query('SELECT nome_negocio FROM usuarios WHERE id=$1', [req.session.userId])).rows[0];
    const t = nodemailer.createTransport({ service:'gmail', auth:{ user:email, pass:senha } });
    await t.sendMail({
      from: `"${u.nome_negocio} via AgendaOK" <${email}>`,
      to: email,
      subject: ' Teste de e-mail — AgendaOK',
      html: `<div style="font-family:Arial;padding:32px;background:#f0fdf4;border-radius:12px;border:2px solid #bbf7d0;max-width:500px;margin:0 auto">
        <h2 style="color:#15803d"> E-mail configurado com sucesso!</h2>
        <p style="color:#334155">Seus clientes receberão as confirmações de agendamento por este endereço.</p>
        <p style="color:#64748b;font-size:13px">— AgendaOK</p>
      </div>`,
    });
    res.json({ sucesso: true });
  } catch(e) { res.status(400).json({ sucesso: false, erro: e.message }); }
});

// POST /negocio/bloquear
router.post('/bloquear', requireAuth, async (req,res)=>{
 const {data,ate,horario,motivo}=req.body||{};
 if(!validDate(data)||typeof horario!=='string'||(ate!==undefined&&(!validDate(ate)||ate<data)))return res.status(400).json({erro:'Data ou horário inválido.'});
 const dates=[];const end=ate||data;
 for(let d=new Date(data+'T12:00:00Z');d.toISOString().slice(0,10)<=end;d.setUTCDate(d.getUTCDate()+1)){dates.push(d.toISOString().slice(0,10));if(dates.length>366)return res.status(400).json({erro:'Limite de 366 dias por bloqueio.'});}
 const uid=req.session.userId;
 try{
  await withBookingLock(uid,async client=>{
   const u=(await client.query('SELECT config FROM usuarios WHERE id=$1',[uid])).rows[0];
   const config=u?.config||{},w=blockWindow(horario,config);
   if(!w)throw new BookingError('Informe todos, HH:MM ou HH:MM-HH:MM.',400);
   // Store exact range so changes to the grid cannot change a block's duration.
   const fmt=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
   const stored=horario==='todos'?'todos':fmt(w[0])+'-'+fmt(w[1]);
   for(const day of dates){
    const occupied=await buscarOcupacoes(uid,day,null,client);
    if(occupied.some(o=>overlap(o.ini,o.fim,...w)))throw new BookingError('Existem agendamentos em '+day.split('-').reverse().join('/')+'. Reagende ou cancele antes de bloquear.');
    const exists=(await client.query('SELECT 1 FROM horarios_bloqueados WHERE negocio_id=$1 AND data=$2 AND horario=$3',[uid,day,stored])).rowCount;
    if(!exists)await client.query('INSERT INTO horarios_bloqueados(id,negocio_id,data,horario,motivo,criado_em) VALUES($1,$2,$3,$4,$5,$6)',[uuidv4(),uid,day,stored,typeof motivo==='string'?motivo.slice(0,300):'',new Date().toISOString()]);
   }
  });res.json({sucesso:true,dias:dates.length});
 }catch(e){res.status(e.status||500).json({erro:e.status?e.message:'Não foi possível bloquear.'});}
});

// GET /negocio/bloqueados
router.get('/bloqueados', requireAuth, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT * FROM horarios_bloqueados WHERE negocio_id=$1 ORDER BY data ASC, horario ASC',
      [req.session.userId]
    );
    res.json({ bloqueados: r.rows });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// DELETE /negocio/bloqueados/:id
router.delete('/bloqueados/:id', requireAuth, async (req, res) => {
  try {
    await withBookingLock(req.session.userId,client=>client.query('DELETE FROM horarios_bloqueados WHERE id=$1 AND negocio_id=$2',[req.params.id,req.session.userId]));
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ── WEB PUSH ─────────────────────────────────────────────────
const { pushAtivo, enviarPushUsuario } = require('../middleware/push');

// GET /negocio/push/chave — chave pública VAPID + status do recurso
router.get('/push/chave', requireAuth, (req, res) => {
  res.json({ ativo: pushAtivo(), chave: process.env.VAPID_PUBLIC_KEY || '' });
});

// POST /negocio/push/inscrever — salva a inscrição deste aparelho
router.post('/push/inscrever', requireAuth, async (req, res) => {
  const sub = req.body;
  if (!sub || !sub.endpoint) return res.status(400).json({ erro: 'Inscrição inválida.' });
  try {
    await pool.query(
      `INSERT INTO push_subscriptions (usuario_id, endpoint, dados)
       VALUES ($1, $2, $3)
       ON CONFLICT (endpoint) DO UPDATE SET usuario_id=EXCLUDED.usuario_id, dados=EXCLUDED.dados`,
      [req.session.userId, sub.endpoint, JSON.stringify(sub)]
    );
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// POST /negocio/push/testar — envia uma notificação de teste
router.post('/push/testar', requireAuth, async (req, res) => {
  await enviarPushUsuario(req.session.userId, {
    titulo: '🔔 Notificações ativas!',
    corpo: 'Você receberá um aviso aqui a cada novo agendamento.',
  });
  res.json({ sucesso: true });
});

// ── EXPORTAÇÃO CSV ───────────────────────────────────────────
function csvCampo(v) {
  const s = String(v ?? '');
  return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvResposta(res, nomeArquivo, linhas) {
  // ﻿ = BOM para o Excel abrir acentos corretamente
  const corpo = '﻿' + linhas.map(l => l.map(csvCampo).join(';')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${nomeArquivo}"`);
  res.send(corpo);
}

// GET /negocio/exportar/agendamentos.csv
router.get('/exportar/agendamentos.csv', requireAuth, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT a.data, a.horario, a.nome, a.telefone, a.servico, a.preco_servico, a.status, a.obs, f.nome AS funcionario
       FROM agendamentos a
       LEFT JOIN funcionarios f ON f.id = a.funcionario_id
       WHERE a.negocio_id=$1
       ORDER BY a.data DESC, a.horario DESC`,
      [req.session.userId]
    );
    const linhas = [['Data','Horário','Cliente','WhatsApp','Serviço','Valor','Status','Profissional','Observações']];
    for (const a of r.rows) {
      linhas.push([
        (a.data||'').split('-').reverse().join('/'), a.horario, a.nome, a.telefone,
        a.servico, a.preco_servico ? String(a.preco_servico).replace('.', ',') : '',
        a.status, a.funcionario || '', a.obs,
      ]);
    }
    csvResposta(res, 'agendamentos.csv', linhas);
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// GET /negocio/exportar/clientes.csv
router.get('/exportar/clientes.csv', requireAuth, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT nome, telefone,
              COUNT(*) AS visitas,
              COUNT(*) FILTER (WHERE status='concluido') AS concluidos,
              COALESCE(SUM(preco_servico) FILTER (WHERE status='concluido'), 0) AS total_gasto,
              MAX(data) AS ultima_visita
       FROM agendamentos
       WHERE negocio_id=$1
       GROUP BY nome, telefone
       ORDER BY MAX(data) DESC`,
      [req.session.userId]
    );
    const linhas = [['Cliente','WhatsApp','Agendamentos','Concluídos','Total gasto (R$)','Última visita']];
    for (const c of r.rows) {
      linhas.push([
        c.nome, c.telefone, c.visitas, c.concluidos,
        String(c.total_gasto).replace('.', ','),
        c.ultima_visita ? c.ultima_visita.split('-').reverse().join('/') : '',
      ]);
    }
    csvResposta(res, 'clientes.csv', linhas);
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// POST /negocio/feedback — usuário envia feedback sobre a plataforma
router.post('/feedback', requireAuth, async (req, res) => {
  const { mensagem } = req.body;
  const msg = (mensagem || '').trim();
  if (!msg) return res.status(400).json({ erro: 'Escreva sua mensagem de feedback.' });
  if (msg.length > 2000) return res.status(400).json({ erro: 'Mensagem muito longa (máx. 2000 caracteres).' });
  try {
    await pool.query(
      `INSERT INTO feedbacks (id, usuario_id, mensagem) VALUES ($1, $2, $3)`,
      [uuidv4(), req.session.userId, msg]
    );
    res.json({ sucesso: true, msg: 'Feedback enviado. Obrigado!' });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

module.exports = router;

// ── NOTIFICAÇÕES ──────────────────────────────────────────────

// GET /negocio/notificacoes
router.get('/notificacoes', requireAuth, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT * FROM notificacoes WHERE usuario_id=$1 ORDER BY criado_em DESC LIMIT 30',
      [req.session.userId]
    );
    const naoLidas = r.rows.filter(n => !n.lida).length;
    res.json({ notificacoes: r.rows, nao_lidas: naoLidas });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// PATCH /negocio/notificacoes/lidas — marca todas como lidas
router.patch('/notificacoes/lidas', requireAuth, async (req, res) => {
  try {
    await pool.query(
      'UPDATE notificacoes SET lida=true WHERE usuario_id=$1',
      [req.session.userId]
    );
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// PATCH /negocio/notificacoes/:id/lida — marca uma como lida
router.patch('/notificacoes/:id/lida', requireAuth, async (req, res) => {
  try {
    await pool.query(
      'UPDATE notificacoes SET lida=true WHERE id=$1 AND usuario_id=$2',
      [req.params.id, req.session.userId]
    );
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// DELETE /negocio/notificacoes — limpa todas
router.delete('/notificacoes', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM notificacoes WHERE usuario_id=$1', [req.session.userId]);
    res.json({ sucesso: true });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});
