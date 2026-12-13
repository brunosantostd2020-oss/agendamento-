'use strict';
const active=['pendente','confirmado','reagendado'];
function schedule(data,hora){return Date.parse(data+'T'+String(hora).slice(0,5)+':00-03:00')}
function statusFor(status,data,hora,now=Date.now()){return active.includes(status)&&schedule(data,hora)<=now?'horario_passado':status}
function eligible(status,data,hora,now=Date.now()){const ms=schedule(data,hora)-now;return ['confirmado','reagendado'].includes(status)&&ms>0&&ms<=600000}
function validSubscription(s){if(!s||typeof s.endpoint!=='string'||s.endpoint.length>2048||!(/^[A-Za-z0-9_-]{87}$/.test(s.keys?.p256dh||''))||!(/^[A-Za-z0-9_-]{22}$/.test(s.keys?.auth||'')))return false;try{const u=new URL(s.endpoint);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&(u.hostname==='fcm.googleapis.com'||u.hostname==='updates.push.services.mozilla.com'||u.hostname==='web.push.apple.com'||u.hostname.endsWith('.push.apple.com')||u.hostname.endsWith('.notify.windows.com'))}catch{return false}}
function canCheckin(status,data,hora,now=Date.now()){const delta=schedule(data,hora)-now;return ['confirmado','reagendado'].includes(status)&&delta<=1800000&&delta>=-1800000}
function canMove(status,data,hora,now=Date.now()){return active.includes(status)&&schedule(data,hora)>now+1800000}
module.exports={active,schedule,statusFor,eligible,validSubscription,canCheckin,canMove};
