const test=require('node:test');const assert=require('node:assert/strict');const {verify,publicConfig}=require('../middleware/turnstile');
const env={TURNSTILE_ENABLED:'true',TURNSTILE_SITE_KEY:'public',TURNSTILE_SECRET_KEY:'private'};
const request=async()=>({ok:true,json:async()=>({success:true,action:'booking',hostname:'agendaok.online'})});
test('disabled rollout does not call provider',async()=>{assert.deepEqual(await verify('',{env:{},request:()=>{throw Error('unexpected')}}),{ok:true})});
test('only public key is returned',()=>assert.deepEqual(publicConfig(env),{enabled:true,sitekey:'public'}));
test('enabled requires credentials and valid token',async()=>{assert.equal((await verify('x',{env:{TURNSTILE_ENABLED:'true'}})).status,503);assert.equal((await verify('',{env,request})).status,400);assert.equal((await verify('x',{env,request})).ok,true)});
test('rejects invalid hostname, action and provider failure',async()=>{for(const d of [{success:true,action:'login',hostname:'agendaok.online'},{success:true,action:'booking',hostname:'other.example'},{success:false}])assert.equal((await verify('x',{env,request:async()=>({ok:true,json:async()=>d})})).ok,false);assert.equal((await verify('x',{env,request:async()=>{throw Error('offline')}})).status,503)});
