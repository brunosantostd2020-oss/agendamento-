'use strict';
(function(root){
 function minutes(h){if(typeof h!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(h))throw Error('Informe horários válidos no formato HH:MM.');const [a,b]=h.split(':').map(Number);return a*60+b;}
 function normalizeSlots(value){if(typeof value!=='string')throw Error('Horários inválidos.');const slots=[...new Set(value.split(',').map(v=>v.trim()).filter(Boolean))];for(const s of slots)minutes(s);if(slots.length>96)throw Error('Use até 96 horários por dia.');return slots.sort();}
 function generateSlots(start,end,step,pause){const a=minutes(start),b=minutes(end);if(b<=a)throw Error('O fechamento precisa ser depois da abertura.');if(![15,20,30,45,60].includes(step))throw Error('Intervalo de grade inválido.');let pa=-1,pb=-1;if(pause){pa=minutes(pause.start);pb=minutes(pause.end);if(pb<=pa||pa<a||pb>b)throw Error('A pausa deve estar dentro do horário de atendimento.');}const slots=[];for(let m=a;m<b;m+=step){if(pause&&m>=pa&&m<pb)continue;slots.push(String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'));}if(!slots.length)throw Error('A grade não possui horários disponíveis.');return slots;}
 const api={normalizeSlots,generateSlots};
 if(typeof module==='object'&&module.exports){module.exports=api;return;}
 root.ConfigAgenda=api;
 const get=id=>document.getElementById(id);if(!get('pg-config'))return;
 const config=get('pg-config'),input=get('cfg-hr');
 function render(){let slots=[];const list=get('cfg-slot-list');list.replaceChildren();try{slots=normalizeSlots(input.value);for(const time of slots){const b=document.createElement('button');b.type='button';b.textContent=time+' ×';b.setAttribute('aria-label','Remover horário '+time);b.onclick=()=>{input.value=slots.filter(t=>t!==time).join(',');render()};list.append(b)}if(!slots.length)list.textContent='Nenhum horário disponível.';}catch(e){list.textContent=e.message;}
 const name=get('cfg-nome').value.trim()||'Seu estabelecimento';get('cfg-preview-name').textContent=name;get('cfg-preview-avatar').textContent=name.split(/\s+/).slice(0,2).map(w=>w.charAt(0)).join('').toUpperCase();
 get('cfg-preview-desc').textContent=get('cfg-desc').value.trim()||'Sua descrição aparece aqui.';
 const raw=get('cfg-cor').value;const rgb=[1,3,5].map(i=>parseInt(raw.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);const cor=.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]>.183?'#087e59':raw;
 get('cfg-preview-avatar').style.background=cor;get('cfg-preview-button').style.background=cor;
 const labels=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];get('cfg-preview-days').textContent=labels.filter((_,i)=>get('cd-'+i).checked).join(' · ')||'Nenhum dia selecionado';get('cfg-preview-count').textContent=slots.length+' horário(s) por dia';
 }
 root.atualizarConfigAgenda=render;config.addEventListener('input',render);config.addEventListener('change',render);
 get('cfg-pausa').addEventListener('change',()=>{get('cfg-pausa-fields').hidden=!get('cfg-pausa').checked;});
 get('cfg-add-btn').onclick=()=>{try{const t=get('cfg-add-time').value;if(!t)throw Error('Informe o horário que deseja adicionar.');input.value=normalizeSlots([input.value,t].filter(Boolean).join(',')).join(',');get('cfg-add-time').value='';render()}catch(e){get('cfg-feedback').textContent=e.message}};
 render();
})(typeof window!=='undefined'?window:globalThis);
