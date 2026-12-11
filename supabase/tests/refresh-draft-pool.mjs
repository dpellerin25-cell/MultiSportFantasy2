import pg from 'pg';
import {PROJECT,connectionConfig} from './hosted-validation.mjs';
import {refreshDraftPool,RefreshError} from './draft-pool-refresh.mjs';
let db;
try{
 const [mode,target,importId,approval,...extra]=process.argv.slice(2);
 if(!['--preview','--apply'].includes(mode)||!target||!importId||extra.length||(mode==='--apply'?!approval:approval!==undefined))throw new RefreshError('Usage: refresh-draft-pool.mjs --preview DRAFT IMPORT | --apply DRAFT IMPORT APPROVAL_HASH');
 if(process.env.DRAFT_TEST_CONFIRM!==PROJECT||!process.env.FANTRAX_CONNECTIONS_FILE)throw new RefreshError('Set DRAFT_TEST_CONFIRM and FANTRAX_CONNECTIONS_FILE to the approved runtime registry');
 db=new pg.Client(connectionConfig(process.env.DRAFT_TEST_DATABASE_URL));await db.connect();
 console.log(JSON.stringify(await refreshDraftPool(db,target,importId,{approval}),null,2));
}catch(e){
 console.error(e instanceof RefreshError?e.message:'Refresh failed; check database access, TLS and schema. Raw errors withheld.');
 console.error('After an uncertain connection loss, retry the identical apply command; its audit receipt prevents duplicate changes.');process.exitCode=1;
}finally{if(db)await db.end();}
