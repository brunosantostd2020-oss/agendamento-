const express = require('express');
const router  = express.Router();

const { v4: uuidv4 } = require('uuid');
const { pool } = require('../middleware/database');
const { enviarConfirmacao } = require('../middleware/email');
const { enviarEmail } = require('../middleware/mailer');
const { enviarPushUsuario } = require('../middleware/push');
const { hojeBR, minutos, buscarOcupacoes, contarProfissionais, temConflito, withBookingLock, checkBooking } = require('../middleware/agenda');
const { validDate, normalizeTime, grid, slotRule, duration } = require('../middleware/agendaRules');
const turnstile=require('../middleware/turnstile');
const {photoUrl,dateWindow,validFlow}=require('../middleware/storefrontRules');
const funnel=require('../middleware/bookingFunnel');
const {rateLimit}=require('../middleware/rateLimit');

router.get('/:slug/info', async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM usuarios WHERE slug=$1 AND ativo=true', [req.params.slug]);
    if (!r.rows.length) return res.status(404).json({ erro: 'Negócio não encontrado.' });
    const u = r.rows[0];

    // Prova social: média e total de avaliações
    let avaliacao = { media: null, total: 0 };
    try {
      const av = (await pool.query(
        'SELECT ROUND(AVG(nota)::numeric, 1) AS media, COUNT(*) AS total FROM avaliacoes WHERE negocio_id=$1',
        [u.id]
      )).rows[0];
      if (parseInt(av.total) > 0) avaliacao = { media: parseFloat(av.media), total: parseInt(av.total) };
    } catch(_) {}

    res.set('Cache-Control','no-store');
    res.json({ turnstile:turnstile.publicConfig(), nome_negocio: u.nome_negocio, nicho: u.nicho, foto_url: photoUrl(u.config?.logo_url)||photoUrl(u.foto_url)||'', capa_url:photoUrl(u.config?.capa_url)||'',
      avaliacao,
      config: { horarios: u.config.horarios, dias_uteis: u.config.dias_uteis, telefone: u.config.telefone, descricao: u.config.descricao, cor: u.config.cor, endereco: u.config.endereco||'', instagram: u.config.instagram||'',
        pix_chave: u.config.pix_chave||'', pix_nome: u.config.pix_nome||'' } });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

router.get('/:slug/horarios', async (req, res) => {
  const { data, funcionario_id, dur } = req.query;
  if (!validDate(data)) return res.status(400).json({ erro: 'Data inválida.' });
  try {
    const r = await pool.query('SELECT * FROM usuarios WHERE slug=$1 AND ativo=true', [req.params.slug]);
    if (!r.rows.length) return res.status(404).json({ erro: 'Negócio não encontrado.' });
    const u = r.rows[0];
    const config=u.config||{};
    const [ocupacoes,numProfs,blockedRows]=await Promise.all([buscarOcupacoes(u.id,data),contarProfissionais(u.id),pool.query('SELECT horario FROM horarios_bloqueados WHERE negocio_id=$1 AND data=$2',[u.id,data])]);
    let durNova=duration(dur);
    if(req.query.servico_id){
      const service=(await pool.query('SELECT duracao FROM servicos WHERE id=$1 AND negocio_id=$2 AND ativo=true',[req.query.servico_id,u.id])).rows[0];
      if(!service)return res.status(400).json({erro:'Serviço indisponível.'});
      durNova=duration(service.duracao);
    }
    if(funcionario_id){
      const professional=(await pool.query('SELECT id FROM funcionarios WHERE id=$1 AND negocio_id=$2 AND ativo=true',[funcionario_id,u.id])).rows[0];
      if(!professional)return res.status(400).json({erro:'Profissional indisponível.'});
    }
    const blocked=blockedRows.rows.map(r=>r.horario);
    const result=grid(config).map(h=>{
      const error=slotRule(config,data,h,blocked,durNova,{publicBooking:true});
      const conflict=temConflito({ini:minutos(h),dur:durNova,funcionarioId:funcionario_id||null,ocupacoes,numProfs,intervalo:config.intervalo});
      return {horario:h,disponivel:!error&&!conflict,motivo:error?(error.includes('passou')?'passado':'bloqueado'):conflict?'ocupado':null};
    });
    res.json({ horarios: result });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

router.get('/:slug/proxima-vaga',rateLimit({windowMs:60000,max:25}),async(req,res)=>{
 try{
 const u=(await pool.query('SELECT id,config FROM usuarios WHERE slug=$1 AND ativo=true',[req.params.slug])).rows[0];if(!u)return res.status(404).json({erro:'Estabelecimento indisponível.'});
 const config=u.config||{},sid=req.query.servico_id,fid=req.query.funcionario_id;
 const [services,professionals]=await Promise.all([pool.query('SELECT id,duracao FROM servicos WHERE negocio_id=$1 AND ativo=true',[u.id]),pool.query('SELECT id FROM funcionarios WHERE negocio_id=$1 AND ativo=true',[u.id])]);
 const service=services.rows.find(s=>s.id===sid);
 if((sid&&!service)||(!sid&&services.rows.length))return res.status(400).json({erro:'Selecione um serviço válido.'});
 if((fid&&!professionals.rows.some(f=>f.id===fid))||(!fid&&professionals.rows.length))return res.status(400).json({erro:'Selecione um profissional válido.'});
 const dates=dateWindow(hojeBR()),end=dates[dates.length-1],dur=duration(service?.duracao);
 const [ags,blocks]=await Promise.all([pool.query("SELECT a.data,a.horario,a.funcionario_id,s.duracao FROM agendamentos a LEFT JOIN servicos s ON s.id=a.servico_id AND s.negocio_id=a.negocio_id WHERE a.negocio_id=$1 AND a.data >= $2 AND a.data <= $3 AND a.status IN ('pendente','confirmado','reagendado')",[u.id,dates[0],end]),pool.query('SELECT data,horario FROM horarios_bloqueados WHERE negocio_id=$1 AND data >= $2 AND data <= $3',[u.id,dates[0],end])]);
 for(const data of dates){const blocked=blocks.rows.filter(b=>b.data===data).map(b=>b.horario),ocupacoes=ags.rows.filter(a=>a.data===data).map(a=>({ini:minutos(a.horario),fim:minutos(a.horario)+duration(a.duracao),func:a.funcionario_id||null}));for(const horario of grid(config)){if(!slotRule(config,data,horario,blocked,dur,{publicBooking:true})&&!temConflito({ini:minutos(horario),dur,funcionarioId:fid||null,ocupacoes,numProfs:professionals.rows.length,intervalo:config.intervalo})){res.set('Cache-Control','no-store');return res.json({vaga:{data,horario}})}}}
 res.set('Cache-Control','no-store');res.json({vaga:null});
 }catch(e){res.status(500).json({erro:'Não foi possível buscar a próxima vaga.'})}
});
router.post('/:slug/funil',rateLimit({windowMs:60000,max:40}),async(req,res)=>{
 const {id,etapa}=req.body||{};if(!validFlow(id)||![1,2,3].includes(etapa))return res.sendStatus(400);
 try{const u=(await pool.query('SELECT id FROM usuarios WHERE slug=$1 AND ativo=true',[req.params.slug])).rows[0];if(!u)return res.sendStatus(404);await funnel.record(u.id,id,etapa);res.sendStatus(204)}catch{res.sendStatus(503)}
});
router.post('/:slug/agendar', async (req, res) => {
  let { nome, telefone, servico, servico_id, preco_servico, data, horario, obs, funcionario_id, funcionario_nome, forma_pagamento } = req.body || {};
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (![nome, telefone, data, horario].every(v => typeof v === 'string' && v.trim()))
    return res.status(400).json({ erro: 'Preencha todos os campos obrigatórios.' });
  if (!validDate(data) || !(horario = normalizeTime(horario)))
    return res.status(400).json({ erro: 'Data ou horário inválido.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ erro: 'E-mail inválido.' });
  const verification=await turnstile.verify(req.body?.turnstile_token);
  if(!verification.ok)return res.status(verification.status).json({erro:verification.message,code:'TURNSTILE'});
  // Forma de pagamento é opcional; só aceita valores conhecidos (evita lixo no banco)
  const formaPag = ['pix','local'].includes(forma_pagamento) ? forma_pagamento : '';
  try {
    const r = await pool.query('SELECT * FROM usuarios WHERE slug=$1 AND ativo=true', [req.params.slug]);
    if (!r.rows.length) return res.status(404).json({ erro: 'Negócio não encontrado.' });
    const u = r.rows[0];
    const agora   = new Date().toLocaleString('pt-BR');
    const tokenC  = uuidv4().replace(/-/g,'');
    const tokenA  = uuidv4().replace(/-/g,'');
    const tokenCF = uuidv4().replace(/-/g,'');
    const agId    = uuidv4();
    const base    = process.env.BASE_URL || '';

    const repeat=typeof req.body?.repetir_token==='string'&&/^[a-f0-9]{32}$/i.test(req.body.repetir_token)?req.body.repetir_token:null;
    if(repeat)await require('../middleware/clientExperience').initialize();
    await withBookingLock(u.id, async client => {
      const {service, professional} = await checkBooking(client,{negocioId:u.id,data,horario,funcionarioId:funcionario_id,servicoId:servico_id,config:u.config,publicBooking:true,requireProfessional:true});
      if (service) { servico = service.nome; preco_servico = service.preco; } else { servico='';preco_servico=null; }
      funcionario_nome = professional?.nome || '';
      await client.query(
      `INSERT INTO agendamentos (id,negocio_id,negocio_slug,nome,email,telefone,servico,servico_id,preco_servico,obs,data,horario,status,token_cancel,token_avalia,token_confirm,funcionario_id,forma_pagamento,criado_em,atualizado_em)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pendente',$13,$14,$15,$16,$17,$18,$18)`,
      [agId, u.id, u.slug, nome.trim(), email.trim().toLowerCase(), telefone.trim(),
       servico||'', servico_id||null, preco_servico||null, obs||'', data, horario,
       tokenC, tokenA, tokenCF, funcionario_id||null, formaPag, agora]
      );
      if(repeat){
       const old=(await client.query("SELECT a.id,j.fidelidade_id FROM agendamentos a LEFT JOIN cliente_jornada j ON j.agendamento_id=a.id WHERE a.negocio_id=$1 AND a.token_avalia=$2 AND regexp_replace(a.telefone,'[^0-9]','','g')=$3 LIMIT 1",[u.id,repeat,telefone.replace(/\D/g,'')])).rows[0];
       if(old)await client.query('INSERT INTO cliente_jornada(agendamento_id,fidelidade_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[agId,old.fidelidade_id||old.id]);
      }
    });

    const [ano, mes, dia] = data.split('-');
    const dataFmt = `${dia}/${mes}/${ano}`;
    const linkConfirmar = `${base}/confirmar/${tokenCF}`;

    // Notifica o dono via WhatsApp (gera link pronto)
    const telDono = u.config?.telefone?.replace(/\D/g,'');
    if (telDono) {
      const numDono = telDono.length <= 11 ? '55'+telDono : telDono;
      const msgDono = encodeURIComponent(
        `Novo agendamento em ${u.nome_negocio}!\n\n` +
        `Cliente: ${nome.trim()}\n` +
        `WhatsApp: ${telefone.trim()}\n` +
        `Data: ${dataFmt}\n` +
        `Horario: ${horario}\n` +
        (funcionario_nome ? `Profissional: ${funcionario_nome}\n` : '') +
        (servico ? `Servico: ${servico}\n` : '') +
        `\nConfirme com 1 clique:\n${linkConfirmar}`
      );
      // Salva o link para retornar ao cliente (opcional)
    }

    // Sino do painel
    const pagTxt = formaPag === 'pix' ? ' Pagamento: Pix.' : formaPag === 'local' ? ' Pagamento: na hora.' : '';
    pool.query(
      `INSERT INTO notificacoes (id, usuario_id, tipo, titulo, mensagem)
       VALUES (gen_random_uuid(), $1, 'info', $2, $3)`,
      [u.id,
       `Novo agendamento recebido: ${nome.trim()}`,
       `${nome.trim()} agendou${servico ? ' ' + servico : ''} para ${dataFmt} às ${horario}.`
         + (funcionario_nome ? ` Com ${funcionario_nome}.` : '')
         + ` WhatsApp: ${telefone.trim()}.`
         + pagTxt]
    ).catch(e => console.error('Notif sino agendamento:', e.message));

    // Push no celular do dono (se ativado)
    enviarPushUsuario(u.id, {
      titulo: 'Mais um agendamento recebido com sucesso!',
      corpo: `${nome.trim()} • ${dataFmt} às ${horario}${servico ? ' · ' + servico : ''}`
        + (funcionario_nome ? ' · '+funcionario_nome : '')
        + ' · Aguardando confirmação',
      tag: 'novo-agendamento-'+agId,
      url: '/painel', urgente: true,
    }).catch(() => {});

    // E-mail com links de cancelar e avaliar
    if (email) enviarConfirmacaoCompleta({
      nomeCliente: nome.trim(), emailCliente: email,
      nomeNegocio: u.nome_negocio, data, horario, servico: servico||'',
      preco: preco_servico, corNegocio: u.config.cor||'#0d9488',
      emailNegocio: u.config.email_negocio||'', senhaEmailNegocio: u.config.email_senha||'',
      linkCancelar: `${base}/cancelar/${tokenC}`,
      linkAvaliar:  `${base}/avaliar/${tokenA}`,
    }).catch(e=>console.error('Email:',e.message));

    // Retorna o link de confirmação para o dono poder enviar pelo WhatsApp
    const telDonoNum = telDono ? (telDono.length <= 11 ? '55'+telDono : telDono) : null;
    const msgWppDono = telDonoNum
      ? `https://wa.me/${telDonoNum}?text=${encodeURIComponent(
          `Novo agendamento em ${u.nome_negocio}!\n\n` +
          `Cliente: ${nome.trim()}\n` +
          `WhatsApp: ${telefone.trim()}\n` +
          `Data: ${dataFmt}\n` +
          `Horario: ${horario}\n` +
          (servico ? `Servico: ${servico}\n` : '') +
          `\nConfirme com 1 clique:\n${linkConfirmar}`
        )}`
      : null;

    if(validFlow(req.body?.funil_id))funnel.record(u.id,req.body.funil_id,4).catch(()=>{});
    res.status(201).json({ sucesso: true, acompanhamento: '/acompanhar#'+tokenA, link_confirmar: linkConfirmar, wpp_dono: msgWppDono });
  } catch(e) { if(e.status) return res.status(e.status).json({erro:e.message}); console.error(e); res.status(500).json({ erro: 'Erro interno.' }); }
});

async function enviarConfirmacaoCompleta({ nomeCliente, emailCliente, nomeNegocio, data, horario, servico, preco, corNegocio, emailNegocio, senhaEmailNegocio, linkCancelar, linkAvaliar }) {
  if (!emailCliente) return;

  const [ano, mes, dia] = data.split('-');
  const dataFmt = `${dia}/${mes}/${ano}`;
  const cor = corNegocio || '#0d9488';
  const precoTxt = preco ? `R$ ${parseFloat(preco).toFixed(2).replace('.', ',')}` : '';

  await enviarEmail({
    fromName: nomeNegocio,
    gmailUser: emailNegocio, gmailPass: senhaEmailNegocio,
    to: emailCliente,
    subject: `Solicitação de agendamento — ${nomeNegocio} • ${dataFmt} as ${horario}`,
    html: `
<div style="font-family:Arial;max-width:560px;margin:0 auto;background:#f8faff;padding:0;border-radius:16px;overflow:hidden">
  <div style="background:${cor};padding:32px;text-align:center;color:white">
    <h1 style="margin:0;font-size:24px;font-weight:800">Solicitação recebida</h1>
    <p style="margin:8px 0 0;opacity:0.9;font-size:15px">${nomeNegocio}</p>
  </div>
  <div style="padding:28px">
    <p style="font-size:16px;color:#334155;margin:0 0 20px">Ola, <strong>${nomeCliente}</strong>. Sua solicitação foi recebida e aguarda confirmação do estabelecimento.</p>
    <div style="background:#f0fdf4;border:2px solid #bbf7d0;border-radius:12px;padding:20px;margin-bottom:20px">
      <table style="width:100%;border-collapse:collapse">
        <tr><td style="padding:8px 0;color:#64748b;font-size:14px;font-weight:600;width:40%">Data</td><td style="padding:8px 0;font-size:14px;font-weight:700;color:#0f172a">${dataFmt}</td></tr>
        <tr style="border-top:1px solid #dcfce7"><td style="padding:8px 0;color:#64748b;font-size:14px;font-weight:600">Horario</td><td style="padding:8px 0;font-size:14px;font-weight:700;color:#0f172a">${horario}</td></tr>
        <tr style="border-top:1px solid #dcfce7"><td style="padding:8px 0;color:#64748b;font-size:14px;font-weight:600">Local</td><td style="padding:8px 0;font-size:14px;font-weight:700;color:#0f172a">${nomeNegocio}</td></tr>
        ${servico ? `<tr style="border-top:1px solid #dcfce7"><td style="padding:8px 0;color:#64748b;font-size:14px;font-weight:600">Servico</td><td style="padding:8px 0;font-size:14px;font-weight:700;color:#0f172a">${servico}${precoTxt?' — '+precoTxt:''}</td></tr>` : ''}
      </table>
    </div>
    <div style="background:#fff7ed;border:2px solid #fed7aa;border-radius:12px;padding:16px;margin-bottom:20px">
      <p style="margin:0;font-size:13px;color:#92400e;font-weight:600">Precisa cancelar? Clique no botao abaixo com ate 24h de antecedencia.</p>
    </div>
    <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap">
      <a href="${linkCancelar}" style="background:#dc2626;color:white;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px">Cancelar agendamento</a>
    </div>
    <p style="font-size:12px;color:#94a3b8;text-align:center;margin-top:20px">Apos o atendimento, voce receberá um link para avaliar o servico.</p>
  </div>
</div>`,
  });
}

// GET /p/:slug/equipe — funcionários ativos do negócio (para página pública)
router.get('/:slug/equipe', async (req, res) => {
  try {
    const u = (await pool.query(
      'SELECT id FROM usuarios WHERE slug=$1 AND ativo=true', [req.params.slug]
    )).rows[0];
    if (!u) return res.json({ funcionarios: [] });

    const r = await pool.query(
      'SELECT id, nome, cargo, cor FROM funcionarios WHERE negocio_id=$1 AND ativo=true ORDER BY nome ASC',
      [u.id]
    );
    res.json({ funcionarios: r.rows });
  } catch(e) { res.json({ funcionarios: [] }); }
});

module.exports = router;
