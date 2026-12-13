'use strict';
const router=require('express').Router(),{pool}=require('../middleware/database'),{pushAtivo}=require('../middleware/push'),{rateLimit}=require('../middleware/rateLimit'),{initialize,find,send}=require('../middleware/clientExperience'),{active,schedule,statusFor,validSubscription,canCheckin,canMove}=require('../middleware/clientExperienceRules');
const {withBookingLock,checkBooking,BookingError,buscarOcupacoes,contarProfissionais,temConflito,minutos}=require('../middleware/agenda');
const {validDate,normalizeTime,grid,slotRule,duration}=require('../middleware/agendaRules');
const {enviarPushUsuario}=require('../middleware/push');
router.use(rateLimit({windowMs:60000,max:60}));router.use((req,res,next)=>{res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');next()});
async function handle(req,res,fn){try{await initialize();const a=await find(req.params.token);if(!a)return res.status(404).json({erro:'Reserva não encontrada.'});await fn(a)}catch(e){console.error('Experiência:',e.message);if(!res.headersSent)res.status(e.status||500).json({erro:e.status?e.message:'Não foi possível concluir. Tente novamente.'})}}
router.get('/:token',(req,res)=>handle(req,res,async a=>{const [rating,reminder,journey,waiting]=await Promise.all([pool.query('SELECT 1 FROM plataforma_avaliacoes WHERE agendamento_id=$1',[a.id]),pool.query('SELECT 1 FROM cliente_lembretes WHERE agendamento_id=$1',[a.id]),pool.query('SELECT j.*, (SELECT COUNT(*)::int FROM cliente_jornada v JOIN agendamentos a ON a.id=v.agendamento_id WHERE v.fidelidade_id=j.fidelidade_id AND v.validado_em IS NOT NULL AND a.status=\'concluido\') AS visitas FROM cliente_jornada j WHERE j.agendamento_id=$1',[a.id]),pool.query('SELECT data,horario,notificado_em FROM cliente_espera WHERE agendamento_id=$1',[a.id])]);const j=journey.rows[0]||{};res.json({negocio_slug:a.negocio_slug,servico_id:a.servico_id,funcionario_id:a.funcionario_id,checkin:!!j.checkin_em&&j.checkin_horario===a.data+'T'+a.horario,checkin_validado:!!j.validado_em,visitas:j.visitas||0,pode_checkin:canCheckin(a.status,a.data,a.horario),pode_reagendar:canMove(a.status,a.data,a.horario),espera:waiting.rows[0]||null,negocio:a.nome_negocio,servico:a.servico,data:a.data,horario:a.horario,duracao:Number(a.duracao)||60,status:statusFor(a.status,a.data,a.horario),avaliado:!!rating.rowCount,lembrete:!!reminder.rowCount,pushKey:pushAtivo()?process.env.VAPID_PUBLIC_KEY:null})}));
router.post('/:token/avaliacao',(req,res)=>handle(req,res,async a=>{const nota=req.body?.nota,comentario=req.body?.comentario??'';if(!Number.isInteger(nota)||nota<1||nota>5||typeof comentario!=='string'||comentario.length>300)return res.status(400).json({erro:'Informe uma nota de 1 a 5 e até 300 caracteres.'});const r=await pool.query('INSERT INTO plataforma_avaliacoes(agendamento_id,nota,comentario) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[a.id,nota,comentario.trim()]);res.json({sucesso:true,ja_avaliado:!r.rowCount})}));
router.post('/:token/lembrete',(req,res)=>handle(req,res,async a=>{if(!pushAtivo())return res.status(503).json({erro:'Notificações indisponíveis.'});if(!active.includes(a.status)||schedule(a.data,a.horario)<=Date.now())return res.status(409).json({erro:'Este horário não está mais ativo.'});const sub=req.body?.subscription;if(!validSubscription(sub))return res.status(400).json({erro:'Dispositivo incompatível com notificações.'});const saved={endpoint:sub.endpoint,keys:{p256dh:sub.keys.p256dh,auth:sub.keys.auth}};await pool.query('INSERT INTO cliente_lembretes(agendamento_id,dados) VALUES($1,$2) ON CONFLICT(agendamento_id) DO UPDATE SET dados=EXCLUDED.dados',[a.id,JSON.stringify(saved)]);let delivered=false;try{await send(saved,{title:'AgendaOK · Reserva registrada',body:'Seu horário: '+a.data.split('-').reverse().join('/')+' às '+a.horario+'. Acompanhe a situação pelo link.',url:'/acompanhar#'+a.token_avalia,tag:'booking-'+a.id},60);delivered=true}catch(e){if([404,410].includes(e.statusCode)){await pool.query('DELETE FROM cliente_lembretes WHERE agendamento_id=$1',[a.id]);return res.status(409).json({erro:'Inscrição expirada. Ative novamente.'})}}res.json({sucesso:true,notificacao_enviada:delivered})}));
router.delete('/:token/lembrete',(req,res)=>handle(req,res,async a=>{await pool.query('DELETE FROM cliente_lembretes WHERE agendamento_id=$1',[a.id]);res.json({sucesso:true})}));
async function notifyOwner(client,a,title,body){await client.query("INSERT INTO notificacoes(usuario_id,tipo,titulo,mensagem) VALUES($1,'info',$2,$3)",[a.negocio_id,title,body]);}
router.get('/:token/horarios',(req,res)=>handle(req,res,async a=>{
 const date=req.query.data;if(!validDate(date))return res.status(400).json({erro:'Data inválida.'});
 const [u,blocks,occupied,count]=await Promise.all([pool.query('SELECT config FROM usuarios WHERE id=$1 AND ativo=true',[a.negocio_id]),pool.query('SELECT horario FROM horarios_bloqueados WHERE negocio_id=$1 AND data=$2',[a.negocio_id,date]),buscarOcupacoes(a.negocio_id,date,a.id),contarProfissionais(a.negocio_id)]);
 if(!u.rows.length)return res.status(404).json({erro:'Estabelecimento indisponível.'});const c=u.rows[0].config||{},dur=duration(a.duracao);
 const horarios=grid(c).map(h=>({horario:h,disponivel:!slotRule(c,date,h,blocks.rows.map(b=>b.horario),dur,{publicBooking:true})&&!temConflito({ini:minutos(h),dur,funcionarioId:a.funcionario_id,ocupacoes:occupied,numProfs:count,intervalo:c.intervalo})}));
 res.json({horarios});
}));
router.post('/:token/reagendar',(req,res)=>handle(req,res,async a=>{
 const data=req.body?.data,horario=normalizeTime(req.body?.horario);
 if(!validDate(data)||!horario)return res.status(400).json({erro:'Informe data e horário.'});
 const changed=await withBookingLock(a.negocio_id,async client=>{
 const current=(await client.query('SELECT * FROM agendamentos WHERE id=$1 FOR UPDATE',[a.id])).rows[0];if(!current||!canMove(current.status,current.data,current.horario))throw new BookingError('Esta reserva não pode mais ser alterada.');
 if(current.data===data&&current.horario===horario)return false;
 const chosen=await checkBooking(client,{negocioId:a.negocio_id,data,horario,funcionarioId:current.funcionario_id,servicoId:current.servico_id,ignoreId:a.id,publicBooking:true,requireProfessional:true});if((chosen.service&&!chosen.service.ativo)||(chosen.professional&&!chosen.professional.ativo))throw new BookingError('Serviço ou profissional indisponível.');
 await client.query("UPDATE agendamentos SET data=$1,horario=$2,status='reagendado',atualizado_em=$3 WHERE id=$4",[data,horario,new Date().toISOString(),a.id]);
 await client.query('UPDATE cliente_jornada SET checkin_em=NULL,checkin_horario=NULL,validado_em=NULL WHERE agendamento_id=$1',[a.id]);
 await client.query('UPDATE cliente_lembretes SET enviado_para=NULL,confirmado_para=NULL,tentativa_ate=NULL WHERE agendamento_id=$1',[a.id]);
 await client.query('DELETE FROM cliente_espera WHERE agendamento_id=$1',[a.id]);
 await notifyOwner(client,a,'Reserva reagendada',current.nome+' alterou para '+data.split('-').reverse().join('/')+' às '+horario+'.');return true;
 });if(changed)enviarPushUsuario(a.negocio_id,{titulo:'Reserva reagendada',corpo:'Novo horário: '+data.split('-').reverse().join('/')+' às '+horario,tag:'move-'+a.id}).catch(()=>{});res.json({sucesso:true});
}));
router.post('/:token/checkin',(req,res)=>handle(req,res,async a=>{
 const changed=await withBookingLock(a.negocio_id,async client=>{
 const current=(await client.query('SELECT * FROM agendamentos WHERE id=$1 FOR UPDATE',[a.id])).rows[0];if(!current||!canCheckin(current.status,current.data,current.horario))throw new BookingError('Check-in disponível de 30 minutos antes até 30 minutos depois do horário.');
 const key=current.data+'T'+current.horario;
 const saved=await client.query("INSERT INTO cliente_jornada(agendamento_id,fidelidade_id,checkin_em,checkin_horario) VALUES($1,$1,now(),$2) ON CONFLICT(agendamento_id) DO UPDATE SET checkin_em=now(),checkin_horario=$2,validado_em=NULL WHERE cliente_jornada.checkin_horario IS DISTINCT FROM $2 RETURNING agendamento_id",[a.id,key]);
 if(saved.rowCount)await notifyOwner(client,a,'Cliente informou chegada',current.nome+' · '+current.horario+' · confira a presença no painel.');return !!saved.rowCount;
 });if(changed)enviarPushUsuario(a.negocio_id,{titulo:'Cliente informou chegada',corpo:'Confira o check-in na agenda.',tag:'checkin-'+a.id}).catch(()=>{});res.json({sucesso:true});
}));
router.post('/:token/espera',(req,res)=>handle(req,res,async a=>{
 const data=req.body?.data,horario=normalizeTime(req.body?.horario),sub=req.body?.subscription;
 if(!pushAtivo())return res.status(503).json({erro:'Notificações indisponíveis.'});
 if(!validDate(data)||!horario||schedule(data,horario)<=Date.now()+1800000||schedule(data,horario)>Date.now()+90*86400000||!validSubscription(sub))return res.status(400).json({erro:'Escolha horário futuro em até 90 dias e autorize as notificações.'});
 const cfg=(await pool.query('SELECT config FROM usuarios WHERE id=$1 AND ativo=true',[a.negocio_id])).rows[0]?.config;if(!cfg||!grid(cfg).includes(horario))return res.status(400).json({erro:'Horário fora da grade.'});
 await pool.query("INSERT INTO cliente_espera(agendamento_id,data,horario,dados) VALUES($1,$2,$3,$4) ON CONFLICT(agendamento_id) DO UPDATE SET data=$2,horario=$3,dados=$4,notificado_em=NULL,tentativa_ate=NULL",[a.id,data,horario,JSON.stringify({endpoint:sub.endpoint,keys:{p256dh:sub.keys.p256dh,auth:sub.keys.auth}})]);res.json({sucesso:true});
}));
router.delete('/:token/espera',(req,res)=>handle(req,res,async a=>{await pool.query('DELETE FROM cliente_espera WHERE agendamento_id=$1',[a.id]);res.json({sucesso:true})}));
module.exports=router;
