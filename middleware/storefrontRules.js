'use strict';
function photoUrl(v){if(typeof v!=='string'||v.length>1000)return null;if(!v.trim())return '';try{const u=new URL(v.trim());return u.protocol==='https:'&&!u.username&&!u.password&&!u.port?u.href:null}catch{return null}}
function dateWindow(start,days=14){return Array.from({length:days},(_,i)=>{const d=new Date(start+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+i);return d.toISOString().slice(0,10)})}
function validFlow(v){return typeof v==='string'&&/^[a-f0-9]{32}$/i.test(v)}
module.exports={photoUrl,dateWindow,validFlow};
