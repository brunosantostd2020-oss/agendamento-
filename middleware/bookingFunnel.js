'use strict';
const {pool}=require('./database'),{validFlow}=require('./storefrontRules');
let init;
function initialize(){if(!init)init=pool.query("CREATE TABLE IF NOT EXISTS booking_funnel (id TEXT NOT NULL, negocio_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, etapa SMALLINT NOT NULL CHECK(etapa BETWEEN 1 AND 4), criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(negocio_id,id)); CREATE INDEX IF NOT EXISTS idx_booking_funnel_date ON booking_funnel(criado_em);").catch(e=>{init=null;throw e});return init}
async function record(uid,id,stage){if(!validFlow(id)||![1,2,3,4].includes(stage))return;await initialize();if(stage===1)await pool.query('INSERT INTO booking_funnel(id,negocio_id,etapa) VALUES($1,$2,1) ON CONFLICT DO NOTHING',[id,uid]);else await pool.query('UPDATE booking_funnel SET etapa=GREATEST(etapa,$3) WHERE id=$1 AND negocio_id=$2 AND etapa >= $3-1',[id,uid,stage]);}
async function cleanup(){await initialize();await pool.query("DELETE FROM booking_funnel WHERE criado_em < now()-interval '90 days'")}
module.exports={initialize,record,cleanup};
