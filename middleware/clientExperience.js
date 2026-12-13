'use strict';
const {pool}=require('./database'),{pushAtivo}=require('./push'),{schedule,eligible,validSubscription}=require('./clientExperienceRules');
let init;
function initialize(){if(!init)init=pool.query(`CREATE TABLE IF NOT EXISTS plataforma_avaliacoes(agendamento_id UUID PRIMARY KEY REFERENCES agendamentos(id) ON DELETE CASCADE,nota SMALLINT NOT NULL CHECK(nota BETWEEN 1 AND 5),comentario TEXT NOT NULL DEFAULT '',criado_em TIMESTAMPTZ NOT NULL DEFAULT now());CREATE TABLE IF NOT EXISTS cliente_lembretes(agendamento_id UUID PRIMARY KEY REFERENCES agendamentos(id) ON DELETE CASCADE,dados JSONB NOT NULL,enviado_para TEXT,confirmado_para TEXT,tentativa_ate TIMESTAMPTZ,criado_em TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS cliente_jornada(agendamento_id UUID PRIMARY KEY REFERENCES agendamentos(id) ON DELETE CASCADE, fidelidade_id UUID NOT NULL, checkin_em TIMESTAMPTZ, checkin_horario TEXT, validado_em TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS idx_jornada_fidelidade ON cliente_jornada(fidelidade_id);
CREATE TABLE IF NOT EXISTS cliente_espera(agendamento_id UUID PRIMARY KEY REFERENCES agendamentos(id) ON DELETE CASCADE,data TEXT NOT NULL,horario TEXT NOT NULL,dados JSONB NOT NULL,notificado_em TIMESTAMPTZ,tentativa_ate TIMESTAMPTZ,criado_em TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_espera_data ON cliente_espera(data,horario);
`).catch(e=>{init=null;throw e});return init}
async function find(token){if(!/^[a-f0-9]{32}$/i.test(token||''))return null;return (await pool.query(`SELECT a.id,a.negocio_id,a.negocio_slug,a.data,a.horario,a.status,a.servico,a.servico_id,a.funcionario_id,a.token_avalia,u.nome_negocio,s.duracao FROM agendamentos a JOIN usuarios u ON u.id=a.negocio_id LEFT JOIN servicos s ON s.id=a.servico_id AND s.negocio_id=a.negocio_id WHERE a.token_avalia=$1 LIMIT 1`,[token])).rows[0]||null}
async function send(sub,payload,ttl){return require('web-push').sendNotification(sub,JSON.stringify(payload),{TTL:ttl,timeout:8000})}
async function run(){if(!pushAtivo())return;await initialize();const now=Date.now(),br=t=>new Date(t-10800000).toISOString().slice(0,16);
 const rows=(await pool.query(`SELECT l.agendamento_id,l.dados,l.enviado_para,l.confirmado_para,a.data,a.horario,a.status,a.token_avalia FROM cliente_lembretes l JOIN agendamentos a ON a.id=l.agendamento_id WHERE a.status IN ('confirmado','reagendado') AND (a.data||'T'||a.horario)>$1 AND (l.confirmado_para IS DISTINCT FROM (a.data||'T'||a.horario) OR ((a.data||'T'||a.horario)<=$2 AND l.enviado_para IS DISTINCT FROM (a.data||'T'||a.horario))) AND (l.tentativa_ate IS NULL OR l.tentativa_ate<now()) ORDER BY a.data,a.horario LIMIT 100`,[br(now),br(now+600000)])).rows;
 for(const a of rows){if(!validSubscription(a.dados))continue;const key=a.data+'T'+a.horario,reminder=eligible(a.status,a.data,a.horario)&&a.enviado_para!==key;const column=reminder?'enviado_para':'confirmado_para';if(a[column]===key)continue;
 const claim=await pool.query(`UPDATE cliente_lembretes l SET tentativa_ate=now()+interval '45 seconds' FROM agendamentos a WHERE l.agendamento_id=$1 AND a.id=l.agendamento_id AND a.status IN ('confirmado','reagendado') AND (a.data||'T'||a.horario)=$2 AND l.${column} IS DISTINCT FROM $2 AND (l.tentativa_ate IS NULL OR l.tentativa_ate<now()) RETURNING l.dados`,[a.agendamento_id,key]);if(!claim.rowCount)continue;
 const remaining=Math.ceil((schedule(a.data,a.horario)-Date.now())/60000);
 if(remaining<=0){await pool.query('UPDATE cliente_lembretes SET tentativa_ate=NULL WHERE agendamento_id=$1',[a.agendamento_id]);continue}
 try{await send(claim.rows[0].dados,{title:reminder?'AgendaOK · Seu horário está chegando':'AgendaOK · Reserva confirmada',body:reminder?'Faltam cerca de '+remaining+' min para seu atendimento.':'Seu atendimento está reservado para '+a.data.split('-').reverse().join('/')+' às '+a.horario+'.',url:'/acompanhar#'+a.token_avalia,tag:'booking-'+a.agendamento_id},Math.max(1,Math.min(3600,Math.floor((schedule(a.data,a.horario)-Date.now())/1000))));
 await pool.query(`UPDATE cliente_lembretes SET ${column}=$2,tentativa_ate=NULL WHERE agendamento_id=$1`,[a.agendamento_id,key]);}catch(e){if([404,410].includes(e.statusCode))await pool.query('DELETE FROM cliente_lembretes WHERE agendamento_id=$1',[a.agendamento_id]);else console.error('Lembrete push:',e.statusCode||'indisponível');}
 }
 await pool.query("DELETE FROM cliente_lembretes l USING agendamentos a WHERE l.agendamento_id=a.id AND (a.status IN ('cancelado','concluido') OR a.data < $1)",[br(now-86400000).slice(0,10)]);
 await runWaitlist();
}
async function runWaitlist(){
 if(!pushAtivo())return;await initialize();
 const {withBookingLock,checkBooking}=require('./agenda');
 const rows=(await pool.query(`SELECT w.*,a.negocio_id,a.negocio_slug,a.servico_id,a.funcionario_id,a.status,a.token_avalia FROM cliente_espera w JOIN agendamentos a ON a.id=w.agendamento_id WHERE w.notificado_em IS NULL AND (w.tentativa_ate IS NULL OR w.tentativa_ate<now()) AND w.data >= $1 ORDER BY w.tentativa_ate NULLS FIRST,w.criado_em LIMIT 40`,[new Date(Date.now()-10800000).toISOString().slice(0,10)])).rows;
 for(const w of rows){
  if(schedule(w.data,w.horario)<=Date.now()+1800000){await pool.query('DELETE FROM cliente_espera WHERE agendamento_id=$1 AND data=$2 AND horario=$3',[w.agendamento_id,w.data,w.horario]);continue}
  if(!validSubscription(w.dados))continue;
  const claimed=await withBookingLock(w.negocio_id,async client=>{
   try{await checkBooking(client,{negocioId:w.negocio_id,data:w.data,horario:w.horario,funcionarioId:w.funcionario_id,servicoId:w.servico_id,publicBooking:true,requireProfessional:true});}catch(e){if(e.status){await client.query("UPDATE cliente_espera SET tentativa_ate=now()+interval '90 seconds' WHERE agendamento_id=$1 AND data=$2 AND horario=$3 AND notificado_em IS NULL AND (tentativa_ate IS NULL OR tentativa_ate<now())",[w.agendamento_id,w.data,w.horario]);return false}throw e}
   return (await client.query("UPDATE cliente_espera SET tentativa_ate=now()+interval '60 seconds' WHERE agendamento_id=$1 AND data=$2 AND horario=$3 AND notificado_em IS NULL AND (tentativa_ate IS NULL OR tentativa_ate<now()) RETURNING agendamento_id",[w.agendamento_id,w.data,w.horario])).rowCount>0;
  });
  if(!claimed)continue;
  try{await send(w.dados,{title:'AgendaOK · Uma vaga surgiu!',body:'Há disponibilidade em '+w.data.split('-').reverse().join('/')+' às '+w.horario+'. Confira antes de reservar.',url:'/acompanhar#'+w.token_avalia,tag:'wait-'+w.agendamento_id},300);await pool.query('UPDATE cliente_espera SET notificado_em=now(),tentativa_ate=NULL WHERE agendamento_id=$1 AND data=$2 AND horario=$3',[w.agendamento_id,w.data,w.horario]);}catch(e){if([404,410].includes(e.statusCode))await pool.query('DELETE FROM cliente_espera WHERE agendamento_id=$1 AND data=$2 AND horario=$3',[w.agendamento_id,w.data,w.horario]);else console.error('Lista de espera push:',e.statusCode||'indisponível')}
 }
 await pool.query('DELETE FROM cliente_espera WHERE data < $1',[new Date(Date.now()-10800000).toISOString().slice(0,10)]);
}
module.exports={initialize,find,run,send,runWaitlist};
