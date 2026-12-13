const express=require('express');
const router=express.Router();
const {pool}=require('../middleware/database');
const {requireAuth}=require('../middleware/auth');
const {validDate}=require('../middleware/agendaRules');
const {hojeBR}=require('../middleware/agenda');
const {randomUUID}=require('crypto');
let initialized=false;
async function initGestao(){
  if(initialized)return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gestao_despesas (
      id UUID PRIMARY KEY, negocio_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      data TEXT NOT NULL, descricao TEXT NOT NULL, categoria TEXT NOT NULL,
      valor NUMERIC(10,2) NOT NULL CHECK(valor>0), criado_em TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_gestao_despesas_mes ON gestao_despesas(negocio_id,data);
    CREATE TABLE IF NOT EXISTS gestao_chamados (
      id UUID PRIMARY KEY, negocio_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      assunto TEXT NOT NULL, mensagem TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'aberto',
      resposta TEXT, criado_em TIMESTAMPTZ DEFAULT NOW(), atualizado_em TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_gestao_chamados_negocio ON gestao_chamados(negocio_id,criado_em);
  `); initialized=true;
}
const month=v=>typeof v==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(v)?v:hojeBR().slice(0,7);
router.use(requireAuth,async(req,res,next)=>{try{await initGestao();next()}catch(e){console.error('Gestão init:',e.message);res.status(503).json({erro:'Central indisponível. Tente novamente.'})}});
router.get('/resumo',async(req,res)=>{
 try{
  const uid=req.session.userId,m=month(req.query.mes);
  const [ag,des,ch]=await Promise.all([
    pool.query(`SELECT a.id,a.data,a.horario,a.nome,a.servico,a.status,a.preco_servico,f.nome AS profissional FROM agendamentos a LEFT JOIN funcionarios f ON f.id=a.funcionario_id AND f.negocio_id=a.negocio_id WHERE a.negocio_id=$1 AND a.data LIKE $2 ORDER BY a.data,a.horario`,[uid,m+'%']),
    pool.query('SELECT id,data,descricao,categoria,valor FROM gestao_despesas WHERE negocio_id=$1 AND data LIKE $2 ORDER BY data DESC',[uid,m+'%']),
    pool.query('SELECT id,assunto,mensagem,status,resposta,criado_em FROM gestao_chamados WHERE negocio_id=$1 ORDER BY criado_em DESC LIMIT 100',[uid])
  ]);
  const receita=ag.rows.filter(a=>a.status==='concluido').reduce((s,a)=>s+Number(a.preco_servico||0),0);
  const despesas=des.rows.reduce((s,a)=>s+Number(a.valor),0);
  res.json({mes:m,agendamentos:ag.rows,despesas:des.rows,chamados:ch.rows,receita,valorDespesas:despesas,saldo:receita-despesas});
 }catch(e){console.error('Gestão resumo:',e.message);res.status(500).json({erro:'Não foi possível carregar os dados.'})}
});
router.post('/despesas',async(req,res)=>{
 const {data,descricao,categoria,valor}=req.body||{},n=Number(valor);
 if(!validDate(data)||typeof descricao!=='string'||!descricao.trim()||descricao.length>200||typeof categoria!=='string'||categoria.length>80||!Number.isFinite(n)||n<=0||n>99999999.99||Math.abs(n*100-Math.round(n*100))>0.00001)return res.status(400).json({erro:'Preencha os dados corretamente.'});
 try{await pool.query('INSERT INTO gestao_despesas(id,negocio_id,data,descricao,categoria,valor) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),req.session.userId,data,descricao.trim(),categoria.trim(),n]);res.status(201).json({sucesso:true})}catch(e){res.status(500).json({erro:'Não foi possível salvar a despesa.'})}
});
router.delete('/despesas/:id',async(req,res)=>{try{const r=await pool.query('DELETE FROM gestao_despesas WHERE id=$1 AND negocio_id=$2',[req.params.id,req.session.userId]);res.status(r.rowCount?200:404).json({sucesso:!!r.rowCount})}catch(e){res.status(400).json({erro:'Não foi possível excluir a despesa.'})}});
router.post('/chamados',async(req,res)=>{
 const {assunto,mensagem}=req.body||{};
 if(typeof assunto!=='string'||!assunto.trim()||assunto.length>120||typeof mensagem!=='string'||!mensagem.trim()||mensagem.length>3000)return res.status(400).json({erro:'Informe assunto e mensagem válidos.'});
 try{await pool.query('INSERT INTO gestao_chamados(id,negocio_id,assunto,mensagem) VALUES($1,$2,$3,$4)',[randomUUID(),req.session.userId,assunto.trim(),mensagem.trim()]);res.status(201).json({sucesso:true})}catch(e){res.status(500).json({erro:'Não foi possível abrir o chamado.'})}
});
module.exports=router;
module.exports.initGestao=initGestao;
