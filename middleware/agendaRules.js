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
module.exports = {validDate, normalizeTime, previousMonth, publicSlotError};
