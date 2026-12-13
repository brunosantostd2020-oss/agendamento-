require('dotenv').config();
const express   = require('express');
const session   = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const cors      = require('cors');
const path      = require('path');
const { pool, initDb, initServicos, initColunas, initExtras, initTrial,
        initTokenConfirm, initPagamento, initFuncionarios, initFeedbacks, initIndices, initPush, initPagamentoLocal } = require('./middleware/database');

const app  = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (process.env.NODE_ENV === 'production' && req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
});
const allowedOrigins = new Set([
  'https://agendaok.online',
  'https://www.agendaok.online',
  'https://agendamento-production-e1a3.up.railway.app',
]);
for (const value of [process.env.BASE_URL, process.env.APP_URL]) {
  if (!value) continue;
  try { allowedOrigins.add(new URL(value).origin); } catch {}
}
app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || allowedOrigins.has(origin) ||
      (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)));
  },
  credentials: true,
}));

// Webhook MP — raw body ANTES do express.json()
app.use('/pagamento/webhook', express.raw({ type: '*/*' }));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
require('./middleware/calendarAssets')(app);
app.use(express.static(path.join(__dirname, 'public')));

// Sessão com timeout e error handler
const sessionStore = new pgSession({
  pool,
  tableName: 'session',
  createTableIfMissing: true,
  errorLog: (e) => console.error('Session store error:', e.message),
});

// Secret da sessão: NUNCA usar valor fixo público. Se faltar a env var,
// gera um aleatório (sessões caem a cada deploy — configure SESSION_SECRET no Railway!)
const SESSION_SECRET = process.env.SESSION_SECRET || (() => {
  console.warn('⚠️  SESSION_SECRET não definida! Usando secret aleatório — os usuários serão deslogados a cada deploy. Configure no Railway.');
  return require('crypto').randomBytes(32).toString('hex');
})();

app.use(session({
  store: sessionStore,
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: false,          // não re-salva sessão a cada request (menos queries)
  cookie: {
    secure:   process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge:   30 * 24 * 60 * 60 * 1000,
    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
  },
}));

// Health check — responde ANTES de qualquer rota (Railway healthcheck)
app.get('/health', (_, res) => res.json({ status: 'ok', ts: Date.now() }));
// Readiness separada: não altera o healthcheck de deploy existente.
app.get('/ready', async (_, res) => {
  let timer;
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 2000); }),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'not_ready' });
  } finally {
    clearTimeout(timer);
  }
});

app.use('/auth',          require('./routes/auth'));
app.use('/negocio',       require('./routes/negocio'));
app.use('/servicos',      require('./routes/servicos'));
app.use('/p',             require('./routes/publico'));
app.use('/extras',        require('./routes/extras'));
app.use('/experiencia',require('./routes/experiencia'));
app.get('/acompanhar',(_,res)=>res.sendFile(path.join(__dirname,'public','acompanhar.html')));
app.use('/admin',         require('./routes/admin'));
app.use('/pagamento',     require('./routes/pagamento'));
app.use('/funcionarios',  require('./routes/funcionarios'));
app.use('/gestao-api', require('./routes/gestao'));
app.get('/gestao', (_, res) => res.sendFile(path.join(__dirname,'public','gestao.html')));

app.get('/cadastro',         (_, res) => res.sendFile(path.join(__dirname, 'public', 'cadastro.html')));
app.get('/login',            (_, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/painel',           (_, res) => res.sendFile(path.join(__dirname, 'public', 'painel.html')));
app.get('/assinar',          (_, res) => res.sendFile(path.join(__dirname, 'public', 'assinar.html')));
// Sucesso MP é tratado pela rota /pagamento/sucesso no router
// ── /agendar/:slug com meta tags dinâmicas ──────────────────────────────────
// Injeta nome/descrição do negócio no <head> pra o link ficar bonito no WhatsApp
const fs = require('fs');
const agendarHtmlCache = fs.readFileSync(path.join(__dirname, 'public', 'agendar.html'), 'utf8');
const escHtml = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

app.get('/agendar/:slug', async (req, res) => {
  const base = (process.env.BASE_URL || 'https://agendaok.online').replace(/\/$/, '');
  let titulo = 'Agendamento Online — AgendaOK';
  let desc   = 'Escolha o serviço e o horário pelo celular — leva menos de 1 minuto.';
  let imagem = base + '/og-image.png';

  try {
    const r = await pool.query(
      'SELECT nome_negocio, config, foto_url FROM usuarios WHERE slug=$1 AND ativo=true', [req.params.slug]
    );
    const u = r.rows[0];
    if (u) {
      titulo = `${u.nome_negocio} — Agende seu horário online`;
      const d = (u.config?.descricao || '').trim();
      if (d) desc = d.length > 150 ? d.slice(0, 147) + '...' : d;
      if (u.foto_url && /^https?:\/\//.test(u.foto_url)) imagem = u.foto_url;
    }
  } catch(e) { /* usa os padrões — nunca quebra a página por causa da meta */ }

  const html = agendarHtmlCache
    .replace(/__OG_TITLE__/g, escHtml(titulo))
    .replace(/__OG_DESC__/g,  escHtml(desc))
    .replace(/__OG_IMAGE__/g, escHtml(imagem))
    .replace(/__OG_URL__/g,   escHtml(`${base}/agendar/${req.params.slug}`));
  res.type('html').send(html);
});
app.get('/cancelar/:token',  (_, res) => res.sendFile(path.join(__dirname, 'public', 'cancelar.html')));
app.get('/avaliar/:token',   (_, res) => res.sendFile(path.join(__dirname, 'public', 'avaliar.html')));
app.get('/confirmar/:token', (_, res) => res.sendFile(path.join(__dirname, 'public', 'confirmar.html')));
app.get('/historico/:slug',  (_, res) => res.sendFile(path.join(__dirname, 'public', 'historico.html')));
app.get('/master',           (_, res) => res.sendFile(path.join(__dirname, 'public', 'master.html')));
app.get('/reagendar',        (_, res) => res.sendFile(path.join(__dirname, 'public', 'reagendar.html')));
app.get('/redefinir/:token', (_, res) => res.sendFile(path.join(__dirname, 'public', 'redefinir.html')));
app.get('/termos',           (_, res) => res.sendFile(path.join(__dirname, 'public', 'termos.html')));
app.get('/privacidade',      (_, res) => res.sendFile(path.join(__dirname, 'public', 'privacidade.html')));
app.get('*',                 (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ── Inicializar banco e subir servidor ──────────────────────────────────────
// Sobe o servidor IMEDIATAMENTE (Railway vê a porta aberta)
// e roda as migrations em background com timeout
const server = app.listen(PORT, () => {
  console.log(`✅ AgendaOK rodando na porta ${PORT}`);
});

// Timeout de segurança: se as inits travarem, loga e continua
async function runInits() {
  const timeout = (ms, name) => new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`Timeout: ${name} demorou mais de ${ms/1000}s`)), ms)
  );

  const safe = async (fn, name) => {
    try {
      await Promise.race([fn(), timeout(15000, name)]);
      console.log(`✅ ${name} OK`);
    } catch(e) {
      console.error(`⚠️  ${name} falhou (não crítico): ${e.message}`);
    }
  };

  await safe(initDb,           'initDb');
  await safe(initServicos,     'initServicos');
  await safe(initColunas,      'initColunas');
  await safe(initExtras,       'initExtras');
  await safe(initTrial,        'initTrial');
  await safe(initTokenConfirm, 'initTokenConfirm');
  await safe(initPagamento,    'initPagamento');
  await safe(initFuncionarios, 'initFuncionarios');
  await safe(initFeedbacks,    'initFeedbacks');
  await safe(initIndices,      'initIndices');
  await safe(initPush,         'initPush');
  await safe(initPagamentoLocal, 'initPagamentoLocal');
  const { initDemo } = require('./middleware/demo');
  await safe(initDemo,         'initDemo');
  await safe(require('./middleware/clientExperience').initialize,'initClientExperience');
  await safe(require('./middleware/bookingFunnel').cleanup,'initBookingFunnel');
  console.log('✅ Todas as migrations concluídas');
}

runInits().catch(e => console.error('Erro nas migrations:', e.message));
setInterval(()=>require('./middleware/bookingFunnel').cleanup().catch(()=>{}),86400000).unref();
let clientReminderRunning=false;
setInterval(async()=>{if(clientReminderRunning)return;clientReminderRunning=true;try{await require('./middleware/clientExperience').run()}catch(e){console.error('Lembretes cliente:',e.message)}finally{clientReminderRunning=false}},30000);

// ── Erros não tratados: loga sem derrubar o servidor ────────────────────────
process.on('unhandledRejection', (reason) => {
  console.error('⚠️  Promise rejeitada sem tratamento:', reason?.message || reason);
});
process.on('uncaughtException', (err) => {
  console.error('🔥 Exceção não capturada:', err?.stack || err);
  // Não derruba o processo — o Railway reiniciaria e derrubaria sessões/jobs.
  // Se começar a aparecer muito no log, é sinal de bug pra investigar.
});

// ── Desligamento gracioso (Railway envia SIGTERM no redeploy) ──────────────
process.on('SIGTERM', () => {
  console.log('🛑 SIGTERM recebido — encerrando com segurança...');
  server.close(() => {
    pool.end()
      .then(() => { console.log('✅ Conexões encerradas.'); process.exit(0); })
      .catch(() => process.exit(0));
  });
  // Se algo travar, força saída em 10s
  setTimeout(() => process.exit(0), 10000).unref();
});

// ── Job diário: aviso de vencimento (roda às 9h horário de Brasília) ──
const { rodarAvisoVencimento } = require('./jobs/avisoVencimento');

function agendarJobDiario() {
  const agora    = new Date();
  // Hora atual em Brasília (UTC-3)
  const agoraBR  = new Date(agora.getTime() - 3*60*60*1000);
  const hBR      = agoraBR.getUTCHours();
  const mBR      = agoraBR.getUTCMinutes();
  // Próximas 9h BR em UTC = 12h UTC
  const alvo     = new Date(agora);
  alvo.setUTCHours(12, 0, 0, 0);
  if (agora >= alvo) alvo.setUTCDate(alvo.getUTCDate() + 1);
  const msAte9h  = alvo - agora;
  console.log(`⏰ Job vencimento agendado para daqui ${Math.round(msAte9h/60000)} min`);
  setTimeout(() => {
    rodarAvisoVencimento();
    // Repetir a cada 24h
    setInterval(rodarAvisoVencimento, 24 * 60 * 60 * 1000);
  }, msAte9h);
}

agendarJobDiario();

// ── Job a cada hora: auto-concluir agendamentos que passaram ──
const { rodarAutoConcluir }      = require('./jobs/autoConcluir');
const { rodarLembreteWhatsApp }  = require('./jobs/lembreteWhatsApp');
const { rodarAniversarios }      = require('./jobs/aniversario');

// Auto-concluir: a cada 1 hora
setTimeout(() => {
  rodarAutoConcluir();
  setInterval(rodarAutoConcluir, 60 * 60 * 1000);
}, 5000);

// Lembrete WhatsApp 1h antes: a cada 15 minutos
setTimeout(() => {
  rodarLembreteWhatsApp();
  setInterval(rodarLembreteWhatsApp, 15 * 60 * 1000);
}, 10000);

// Aniversários: 1x por dia às 8h BR (11h UTC)
(function agendarAniversario() {
  const agora = new Date();
  const alvo  = new Date(agora);
  alvo.setUTCHours(11, 0, 0, 0);
  if (agora >= alvo) alvo.setUTCDate(alvo.getUTCDate() + 1);
  setTimeout(() => {
    rodarAniversarios();
    setInterval(rodarAniversarios, 24 * 60 * 60 * 1000);
  }, alvo - agora);
})();

// ── Backup semanal do banco: domingos às 4h BR (7h UTC) ─────────────────────
const { rodarBackupBanco } = require('./jobs/backupBanco');
(function agendarBackup() {
  const agora = new Date();
  const alvo  = new Date(agora);
  alvo.setUTCHours(7, 0, 0, 0);
  // Avança até o próximo domingo às 7h UTC
  while (alvo <= agora || alvo.getUTCDay() !== 0) alvo.setUTCDate(alvo.getUTCDate() + 1);
  console.log(`💾 Backup semanal agendado para ${alvo.toISOString()}`);
  setTimeout(() => {
    rodarBackupBanco();
    setInterval(rodarBackupBanco, 7 * 24 * 60 * 60 * 1000);
  }, alvo - agora);
})();

// ── Jobs diários às 11h UTC (8h BR): relatório mensal (dia 1º), clientes
//    sumidos (segundas) e limpeza da conta demo. Cada job decide internamente
//    se hoje é o seu dia de rodar. ─────────────────────────────────────────────
const { rodarRelatorioMensal } = require('./jobs/relatorioMensal');
const { rodarClientesSumidos } = require('./jobs/clientesSumidos');
const { limparDemo }           = require('./middleware/demo');

(function agendarDiarios() {
  const agora = new Date();
  const alvo  = new Date(agora);
  alvo.setUTCHours(11, 10, 0, 0); // 11:10 UTC pra não colidir com o job de aniversário (11:00)
  if (agora >= alvo) alvo.setUTCDate(alvo.getUTCDate() + 1);
  const rodada = () => {
    rodarRelatorioMensal().catch(e => console.error('Relatório mensal:', e.message));
    rodarClientesSumidos().catch(e => console.error('Clientes sumidos:', e.message));
    limparDemo();
  };
  setTimeout(() => {
    rodada();
    setInterval(rodada, 24 * 60 * 60 * 1000);
  }, alvo - agora);
})();
