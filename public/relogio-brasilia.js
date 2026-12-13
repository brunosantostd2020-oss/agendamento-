'use strict';
(function(){
 const clocks=Array.from(document.querySelectorAll('[data-br-clock]'));if(!clocks.length)return;
 const opts={timeZone:'America/Sao_Paulo'};
 const time=new Intl.DateTimeFormat('pt-BR',{...opts,hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
 const date=new Intl.DateTimeFormat('pt-BR',{...opts,weekday:'short',day:'2-digit',month:'2-digit',year:'numeric'});
 let offset=0;
 function render(){const now=new Date(Date.now()+offset);for(const c of clocks){c.querySelector('[data-br-date]').textContent=date.format(now);const t=c.querySelector('[data-br-time]');t.textContent=time.format(now);t.dateTime=now.toISOString();}}
 async function sync(){const start=Date.now();try{const r=await fetch('/health',{cache:'no-store'});if(!r.ok)return;const d=await r.json(),end=Date.now();if(Number.isFinite(d.ts)&&end-start<10000){offset=d.ts-(start+end)/2;render();}}catch{}}
 render();setInterval(render,1000);sync();setInterval(sync,300000);document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();sync();}});
})();
