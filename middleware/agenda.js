const { pool } = require('./database');
const { publicSlotError } = require('./agendaRules');

class BookingError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}
// Serialize competing writes for the same establishment, including across replicas.
async function withBookingLock(negocioId, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [negocioId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}
async function checkBooking(client, { negocioId, data, horario, funcionarioId, servicoId, ignoreId, config, publicBooking = false, requireProfessional = false }) {
  if (publicBooking) {
    const blocked = (await client.query('SELECT horario FROM horarios_bloqueados WHERE negocio_id=$1 AND data=$2', [negocioId,data])).rows.map(r=>r.horario);
    const error = publicSlotError(config, data, horario, blocked);
    if (error) throw new BookingError(error);
  }
  let service = null;
  if (servicoId) {
    service = (await client.query('SELECT nome, preco, duracao, ativo FROM servicos WHERE id=$1 AND negocio_id=$2', [servicoId,negocioId])).rows[0];
    if (!service || (publicBooking && !service.ativo && !ignoreId)) throw new BookingError('Serviço indisponível.',400);
  }
  let professional = null;
  if (funcionarioId) {
    professional = (await client.query('SELECT nome, ativo FROM funcionarios WHERE id=$1 AND negocio_id=$2', [funcionarioId,negocioId])).rows[0];
    if (!professional || (!professional.ativo && !ignoreId)) throw new BookingError('Profissional indisponível.',400);
  }
  const occupancies = await buscarOcupacoes(negocioId,data,ignoreId,client);
  const count = await contarProfissionais(negocioId,client);
  if (requireProfessional && count > 0 && !funcionarioId) throw new BookingError('Selecione um profissional.',400);
  if (temConflito({ini:minutos(horario),dur:service?.duracao,funcionarioId,ocupacoes:occupancies,numProfs:count})) throw new BookingError('Horário já reservado. Escolha outro.');
  if (publicBooking && Number(config?.intervalo)>0 && occupancies.some(o => (!funcionarioId || !o.func || o.func===funcionarioId) && Math.abs(minutos(horario)-o.ini)>0 && Math.abs(minutos(horario)-o.ini)<Number(config.intervalo))) throw new BookingError('Horário indisponível pelo intervalo de atendimento.');
  return { service, professional };
}

// Data de hoje no fuso de Brasília (UTC-3)
function hojeBR() {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().split('T')[0];
}

function minutos(h) {
  const [hh, mm] = (h || '0:0').split(':').map(Number);
  return hh * 60 + (mm || 0);
}

// Ocupações do dia com a duração real do serviço (quando conhecida).
// Agendamento sem serviço vinculado ocupa apenas o próprio slot (comportamento antigo).
async function buscarOcupacoes(negocioId, data, ignorarId, db = pool) {
  const rows = (await db.query(
    `SELECT a.id, a.horario, a.funcionario_id, s.duracao
     FROM agendamentos a
     LEFT JOIN servicos s ON s.id = a.servico_id
     WHERE a.negocio_id=$1 AND a.data=$2 AND a.status IN ('pendente','confirmado','reagendado')`,
    [negocioId, data]
  )).rows;
  return rows
    .filter(r => !ignorarId || r.id !== ignorarId)
    .map(r => {
      const ini = minutos(r.horario);
      const dur = parseInt(r.duracao) || 0;
      return { ini, fim: ini + Math.max(dur, 1), func: r.funcionario_id || null };
    });
}

async function contarProfissionais(negocioId, db = pool) {
  return +(await db.query(
    'SELECT COUNT(*) FROM funcionarios WHERE negocio_id=$1 AND ativo=true', [negocioId]
  )).rows[0].count;
}

// Conflito de um novo agendamento [ini, ini+dur):
// — Sem equipe: qualquer sobreposição bloqueia (1 atendimento por vez).
// — Com equipe: profissional escolhido ocupado bloqueia; senão bloqueia
//   apenas quando TODOS os profissionais estão ocupados (capacidade cheia).
function temConflito({ ini, dur, funcionarioId, ocupacoes, numProfs }) {
  const fim = ini + Math.max(parseInt(dur) || 0, 1);
  const sobrepostos = ocupacoes.filter(o => ini < o.fim && o.ini < fim);
  if (numProfs > 0) {
    if (funcionarioId && sobrepostos.some(o => o.func === funcionarioId)) return true;
    return sobrepostos.length >= numProfs;
  }
  return sobrepostos.length >= 1;
}

module.exports = { hojeBR, minutos, buscarOcupacoes, contarProfissionais, temConflito, withBookingLock, checkBooking, BookingError };
