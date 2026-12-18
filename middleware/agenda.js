const { pool } = require('./database');
const { slotRule, duration, occupancyConflict } = require('./agendaRules');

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
async function checkBooking(client, { negocioId, data, horario, funcionarioId, servicoId, ignoreId, config, publicBooking = false, requireProfessional = false, completedManual = false }) {
  // Read the latest settings inside the same transaction as the reservation.
  const u=(await client.query('SELECT config,ativo FROM usuarios WHERE id=$1',[negocioId])).rows[0];
  if(!u||!u.ativo)throw new BookingError('Estabelecimento indisponível.',404);
  config=u.config||{};
  const blocked=(await client.query('SELECT horario FROM horarios_bloqueados WHERE negocio_id=$1 AND data=$2',[negocioId,data])).rows.map(r=>r.horario);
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
  if(publicBooking&&!servicoId&&!ignoreId){
    const active=(await client.query('SELECT 1 FROM servicos WHERE negocio_id=$1 AND ativo=true LIMIT 1',[negocioId])).rowCount;
    if(active)throw new BookingError('Selecione um serviço.',400);
  }
  // O dono pode lançar um atendimento já realizado fora da grade, sem oferecer vagas ao público.
  if (completedManual && !publicBooking) {
    const nowBR = new Date(Date.now() - 10800000).toISOString().slice(0,16);
    if (data + 'T' + horario > nowBR) throw new BookingError('O horário informado ainda não passou.',400);
  } else {
    const error=slotRule(config,data,horario,blocked,service?.duracao,{publicBooking});
    if(error)throw new BookingError(error);
  }
  const occupancies = await buscarOcupacoes(negocioId,data,ignoreId,client,completedManual);
  const count = await contarProfissionais(negocioId,client);
  if (requireProfessional && count > 0 && !funcionarioId) throw new BookingError('Selecione um profissional.',400);
  if (temConflito({ini:minutos(horario),dur:completedManual ? 1 : service?.duracao,funcionarioId,
    ocupacoes:completedManual ? occupancies.filter(o=>o.ini===minutos(horario)) : occupancies,
    numProfs:count,intervalo:completedManual ? 0 : config.intervalo}))
    throw new BookingError(completedManual ? 'Já existe um atendimento neste horário. Confira a agenda.' : 'Horário já reservado ou sem intervalo suficiente. Escolha outro.');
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
async function buscarOcupacoes(negocioId, data, ignorarId, db = pool, includeCompleted = false) {
  const rows = (await db.query(
    `SELECT a.id, a.horario, a.funcionario_id, s.duracao
     FROM agendamentos a
     LEFT JOIN servicos s ON s.id = a.servico_id
     WHERE a.negocio_id=$1 AND a.data=$2 AND (a.status IN ('pendente','confirmado','reagendado')
       OR ($3::boolean AND a.status='concluido'))`,
    [negocioId, data,includeCompleted]
  )).rows;
  return rows
    .filter(r => !ignorarId || r.id !== ignorarId)
    .map(r => {
      const ini = minutos(r.horario);
      const dur = duration(r.duracao);
      return { ini, fim: ini + dur, func: r.funcionario_id || null };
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
function temConflito(args) { return occupancyConflict(args); }

module.exports = { hojeBR, minutos, buscarOcupacoes, contarProfissionais, temConflito, withBookingLock, checkBooking, BookingError };
