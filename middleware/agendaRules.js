'use strict';
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value;
}
function normalizeTime(value) {
  if (typeof value !== 'string' || !/^\d{1,2}:[0-5]\d$/.test(value.trim())) return null;
  const [h,m] = value.trim().split(':');
  return Number(h) < 24 ? h.padStart(2,'0') + ':' + m : null;
}
function previousMonth(date) {
  const first = new Date(date.slice(0,7) + '-01T12:00:00Z');
  first.setUTCMonth(first.getUTCMonth()-1);
  return first.toISOString().slice(0,7);
}
function minutes(h) { const [hh,mm] = h.split(':').map(Number); return hh*60+mm; }
function publicSlotError(config, date, time, blocked, now = Date.now()) {
  const br = new Date(now - 3*3600000);
  const today = br.toISOString().slice(0,10);
  if (!validDate(date) || !normalizeTime(time)) return 'Data ou horário inválido.';
  if (date < today || (date === today && minutes(time) < br.getUTCHours()*60+br.getUTCMinutes()+30)) return 'Horário já passou ou está muito próximo.';
  const days = String(config?.dias_uteis || '').trim();
  if (days && !days.split(',').map(Number).includes(new Date(date+'T12:00:00Z').getUTCDay())) return 'Dia não disponível.';
  const times = String(config?.horarios || '').split(',').map(normalizeTime).filter(Boolean);
  if (!times.includes(time)) return 'Horário não oferecido.';
  if (blocked.includes('todos') || blocked.map(normalizeTime).includes(time)) return 'Horário bloqueado.';
  return null;
}
function grid(config){return [...new Set(String(config?.horarios||'').split(',').map(normalizeTime).filter(Boolean))].sort();}
function duration(value){const n=Number(value);return Number.isFinite(n)&&n>0?Math.min(1440,Math.ceil(n)):60;}
function overlap(a,b,c,d){return a<d&&c<b;}
function blockWindow(value,config){
 if(value==='todos')return [0,1440];
 const range=typeof value==='string'&&value.match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
 if(range&&normalizeTime(range[1])&&(range[2]==='24:00'||normalizeTime(range[2]))&&minutes(range[2])>minutes(range[1]))return [minutes(range[1]),minutes(range[2])];
 const h=normalizeTime(value);if(!h)return null;
 const g=grid(config).map(minutes), gaps=g.slice(1).map((v,i)=>v-g[i]).filter(v=>v>0);
 return [minutes(h),Math.min(1440,minutes(h)+(Number(config?.grade_passo)|| (gaps.length?Math.min(...gaps):60)))];
}
function slotRule(config,date,time,blocked,dur,opts={}){
 const now=opts.now??Date.now(),br=new Date(now-3*3600000),today=br.toISOString().slice(0,10);
 if(!validDate(date)||!normalizeTime(time))return 'Data ou horário inválido.';
 const start=minutes(time),end=start+duration(dur);
 if(!opts.allowPast&&(date<today||(date===today&&start<br.getUTCHours()*60+br.getUTCMinutes()+(opts.publicBooking?30:0))))return 'Horário já passou ou está muito próximo.';
 const days=String(config?.dias_uteis||'').trim();
 if(days&&!days.split(',').map(Number).includes(new Date(date+'T12:00:00Z').getUTCDay()))return 'Dia não disponível.';
 if(!grid(config).includes(time))return 'Horário não oferecido.';
 if(end>1440||(normalizeTime(config?.grade_fim)&&end>minutes(config.grade_fim)))return 'O serviço ultrapassa o horário de atendimento.';
 if(normalizeTime(config?.pausa_inicio)&&normalizeTime(config?.pausa_fim)&&overlap(start,end,minutes(config.pausa_inicio),minutes(config.pausa_fim)))return 'O serviço invade a pausa de atendimento.';
 if(blocked.some(b=>{const w=blockWindow(b,config);return w&&overlap(start,end,...w)}))return 'Horário bloqueado.';
 return null;
}
function occupancyConflict({ini,dur,funcionarioId,ocupacoes,numProfs,intervalo=0}){
 const fim=ini+duration(dur),gap=Math.max(0,Number(intervalo)||0);
 const overlaps=ocupacoes.filter(o=>overlap(ini,fim+gap,o.ini,o.fim+gap));
 if(!numProfs)return overlaps.length>0;
 // Legacy bookings without an assigned professional are treated conservatively.
 if(funcionarioId)return overlaps.some(o=>!o.func||o.func===funcionarioId);
 return overlaps.length>0;
}
module.exports = {validDate, normalizeTime, previousMonth, publicSlotError,grid,duration,overlap,blockWindow,slotRule,occupancyConflict};
