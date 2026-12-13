'use strict';
const el=id=>document.getElementById(id);
const key='agendaok_login_email';
const email=el('email'), password=el('senha'), remember=el('lembrar');
try{const saved=localStorage.getItem(key);if(saved){email.value=saved;remember.checked=true}}catch{}
remember.addEventListener('change',()=>{if(!remember.checked)try{localStorage.removeItem(key)}catch{}});
el('year').textContent=new Date().getFullYear();
function notice(node,message,isError){node.textContent=message;node.hidden=false;node.classList.toggle('error',!!isError)}
async function post(path,data){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
 try{const response=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:controller.signal});
 let result={};try{result=await response.json()}catch{}
 if(!response.ok)throw new Error(result.erro|| (response.status===429?'Muitas tentativas. Aguarde e tente novamente.':'Não foi possível concluir. Tente novamente.'));
 return result;
 }finally{clearTimeout(timer)}
}
el('toggle-pw').addEventListener('click',e=>{const b=e.currentTarget,show=password.type==='password';password.type=show?'text':'password';b.setAttribute('aria-pressed',String(show));b.setAttribute('aria-label',show?'Ocultar senha':'Mostrar senha')});
el('login-form').addEventListener('submit',async e=>{
 e.preventDefault();const b=el('btn-entrar'),err=el('erro');if(b.disabled)return;err.hidden=true;b.disabled=true;b.textContent='Entrando…';
 try{const d=await post('/auth/login',{email:email.value.trim(),senha:password.value});if(!d.sucesso)throw Error('Não foi possível entrar.');
 try{if(remember.checked)localStorage.setItem(key,email.value.trim());else localStorage.removeItem(key)}catch{}
 location.replace(d.isAdmin?'/master':'/painel');
 }catch(error){notice(err,error.name==='AbortError'?'A conexão demorou. Tente novamente.':error.message==='Failed to fetch'?'Sem conexão. Verifique sua internet.':error.message,true)}
 finally{b.disabled=false;b.textContent='Acessar minha conta →'}
});
el('recover-toggle').addEventListener('click',e=>{const box=el('rec-box'),open=box.hidden;box.hidden=!open;e.currentTarget.setAttribute('aria-expanded',String(open));if(open){el('rec-email').value=email.value.trim();el('rec-email').focus()}});
el('rec-form').addEventListener('submit',async e=>{
 e.preventDefault();const b=el('rec-btn'),msg=el('rec-msg');if(b.disabled)return;msg.hidden=true;b.disabled=true;b.textContent='Enviando…';
 try{const d=await post('/auth/recuperar',{email:el('rec-email').value.trim()});notice(msg,d.msg||'Se este e-mail estiver cadastrado, você receberá o link. Confira também a caixa de spam.',false)}
 catch(error){notice(msg,error.name==='AbortError'?'A conexão demorou. Tente novamente.':error.message,true)}
 finally{b.disabled=false;b.textContent='Enviar link'}
});
