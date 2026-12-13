'use strict';
const path=require('node:path');
const root=path.join(__dirname,'../node_modules/@fullcalendar');
const files={'core.js':'core/index.global.min.js','daygrid.js':'daygrid/index.global.min.js','timegrid.js':'timegrid/index.global.min.js','list.js':'list/index.global.min.js','interaction.js':'interaction/index.global.min.js','pt-br.js':'core/locales/pt-br.global.min.js'};
module.exports=function calendarAssets(app){app.get('/assets/fullcalendar/:asset',(req,res)=>{const file=Object.hasOwn(files,req.params.asset)&&files[req.params.asset];if(!file)return res.sendStatus(404);res.sendFile(path.join(root,file),{maxAge:'1d'});});};
