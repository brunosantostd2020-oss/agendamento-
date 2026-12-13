'use strict';
const $=id=>document.getElementById(id);
const brl=v=>Number(v||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
$('mes').value=today.slice(0,7);
document.querySelector('[name=data]').value=today;
let model=null,selected=today;
function message(s,error=false){$('message').textContent=s;$('message').className=error?'error':''}
async function api(path,method='GET',body){const r=await fetch('/gestao-api'+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});if(r.status===401){location.href='/login';throw Error('Faça login.')}const d=await r.json();if(!r.ok)throw Error(d.erro||'Não foi possível concluir.');return d}
function node(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function table(target,headers,rows){target.replaceChildren();const t=node('table'),h=node('tr');headers.forEach(x=>h.append(node('th',x)));const thead=node('thead');thead.append(h);t.append(thead);const body=node('tbody');for(const row of rows){const tr=node('tr');for(const value of row){const td=node('td');if(value instanceof Node)td.append(value);else td.textContent=value??'—';tr.append(td)}body.append(tr)}t.append(body);target.append(t);if(!rows.length)target.append(node('p','Nenhum registro neste período.'))}
function calendar(){
 const c=$('calendar');c.replaceChildren();
 ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].forEach(d=>c.append(node('div',d,'weekday')));
 const [y,m]=model.mes.split('-').map(Number),first=new Date(y,m-1,1).getDay(),last=new Date(y,m,0).getDate();
 for(let i=0;i<first;i++)c.append(node('div'));
 for(let d=1;d<=last;d++){const date=model.mes+'-'+String(d).padStart(2,'0'),ags=model.agendamentos.filter(a=>a.data===date),b=node('button',String(d),'day'+(date===selected?' selected':''));b.type='button';b.append(node('small',ags.length?ags.length+' ag.':''));b.addEventListener('click',()=>{selected=date;calendar()});c.append(b)}
 $('dayTitle').textContent='Agendamentos de '+selected.split('-').reverse().join('/');
 table($('appointments'),['Horário','Cliente','Serviço','Profissional','Status','Valor'],model.agendamentos.filter(a=>a.data===selected).map(a=>[a.horario,a.nome,a.servico,a.profissional,a.status,brl(a.preco_servico)]));
}
async function load(){try{message('Carregando…');model=await api('/resumo?mes='+encodeURIComponent($('mes').value));if(!selected.startsWith(model.mes))selected=model.mes+'-01';$('receita').textContent=brl(model.receita);$('despesas').textContent=brl(model.valorDespesas);$('saldo').textContent=brl(model.saldo);calendar();
 table($('expenseRows'),['Data','Descrição','Categoria','Valor','Ação'],model.despesas.map(d=>{const b=node('button','Excluir');b.type='button';b.onclick=async()=>{if(!confirm('Excluir esta despesa?'))return;try{await api('/despesas/'+d.id,'DELETE');await load()}catch(e){message(e.message,true)}};return[d.data,d.descricao,d.categoria,brl(d.valor),b]}));
 table($('tickets'),['Assunto','Mensagem','Status','Resposta'],model.chamados.map(c=>[c.assunto,c.mensagem,c.status,c.resposta]));message('Dados atualizados.')}catch(e){message(e.message,true)}}
for(const [id,path] of [['expenseForm','/despesas'],['ticketForm','/chamados']])$(id).addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;try{await api(path,'POST',Object.fromEntries(new FormData(form)));form.reset();if(id==='expenseForm')form.elements.data.value=today;await load()}catch(err){message(err.message,true)}finally{button.disabled=false}});
$('refresh').onclick=load;$('mes').onchange=load;$('print').onclick=()=>window.print();
function cell(x){let s=String(x??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
$('csv').onclick=()=>{if(!model)return;const rows=[['Tipo','Data','Descrição','Valor','Status'],...model.agendamentos.map(a=>['Atendimento',a.data,a.servico,a.preco_servico,a.status]),...model.despesas.map(d=>['Despesa',d.data,d.descricao,d.valor,d.categoria])];const b=new Blob(['\uFEFF'+rows.map(r=>r.map(cell).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(b),a=node('a');a.href=url;a.download='agendaok-'+model.mes+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
load();
