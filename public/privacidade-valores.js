'use strict';
(function(){
  const key='agendaok_ocultar_valores';
  const root=document.documentElement;
  let hidden=false;
  try{hidden=localStorage.getItem(key)==='1'}catch{}
  function apply(){
    root.dataset.hideValues=String(hidden);
    const b=document.getElementById('toggle-valores');
    if(b){const label=hidden?'Mostrar valores':'Ocultar valores';b.setAttribute('aria-pressed',String(hidden));b.setAttribute('aria-label',label);b.title=label;const s=b.querySelector('span');if(s)s.textContent=label}
  }
  // Wrap rendered BRL text, preserving textContent and avoiding edits to inputs.
  const pattern=/R\$\s*[-−]?\s*\d[\d.,]*/g;
  function scan(node){
    if(!node)return;
    if(node.nodeType===1 && node.closest('script,style,textarea,input,select,.money-private,[contenteditable]'))return;
    if(node.nodeType===3){
      if(node.parentElement?.closest('script,style,textarea,input,select,.money-private,[contenteditable]'))return;
      const value=node.nodeValue;pattern.lastIndex=0;
      if(!pattern.test(value))return;
      pattern.lastIndex=0;let last=0;const frag=document.createDocumentFragment();
      for(const m of value.matchAll(pattern)){frag.append(document.createTextNode(value.slice(last,m.index)));const s=document.createElement('span');s.className='money-private';s.textContent=m[0];frag.append(s);last=m.index+m[0].length}
      frag.append(document.createTextNode(value.slice(last)));node.replaceWith(frag);return;
    }
    if(node.nodeType===1)Array.from(node.childNodes).forEach(scan);
  }
  apply();
  document.getElementById('toggle-valores')?.addEventListener('click',()=>{hidden=!hidden;try{localStorage.setItem(key,hidden?'1':'0')}catch{}apply()});
  scan(document.body);
  new MutationObserver(records=>{for(const r of records){if(r.type==='characterData')scan(r.target);else for(const n of r.addedNodes)scan(n)}}).observe(document.body,{subtree:true,childList:true,characterData:true});
})();
