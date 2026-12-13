'use strict';
const ACTION='booking';
function configuration(env=process.env){
 const sitekey=(env.TURNSTILE_SITE_KEY||'').trim(),secret=(env.TURNSTILE_SECRET_KEY||'').trim();
 const enabled=env.TURNSTILE_ENABLED==='true';
 return {enabled,configured:!!(sitekey&&secret),sitekey,secret,hosts:(env.TURNSTILE_HOSTNAMES||'agendaok.online,www.agendaok.online').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean)};
}
function publicConfig(env){const c=configuration(env);return {enabled:c.enabled,sitekey:c.enabled&&c.configured?c.sitekey:null};}
async function verify(token,{env=process.env,request=globalThis.fetch}={}){
 const c=configuration(env);
 if(!c.enabled)return {ok:true};
 if(!c.configured)return {ok:false,status:503,message:'Verificação de segurança indisponível. Tente mais tarde.'};
 if(typeof token!=='string'||!token.trim()||token.length>2048)return {ok:false,status:400,message:'Conclua a verificação de segurança.'};
 try{
 const r=await request('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({secret:c.secret,response:token}),signal:AbortSignal.timeout(6000)});
 if(!r.ok)throw Error('siteverify unavailable');
 const d=await r.json();
 if(d.success===true&&d.action===ACTION&&typeof d.hostname==='string'&&c.hosts.includes(d.hostname.toLowerCase()))return {ok:true};
 if(Array.isArray(d['error-codes'])&&d['error-codes'].some(x=>['internal-error','invalid-input-secret','missing-input-secret'].includes(x)))return {ok:false,status:503,message:'Verificação de segurança indisponível. Tente novamente.'};
 return {ok:false,status:403,message:'Verificação inválida ou expirada. Tente novamente.'};
 }catch{return {ok:false,status:503,message:'Não foi possível verificar a segurança. Tente novamente.'};}
}
module.exports={publicConfig,verify};
