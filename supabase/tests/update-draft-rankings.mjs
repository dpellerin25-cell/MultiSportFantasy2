import pg from 'pg';
import {PROJECT,connectionConfig} from './hosted-validation.mjs';
import {updateRankings,RankingUpdateError} from './fantrax-ranking-update.mjs';
let db;
try{
 const [mode,target,approval,...extra]=process.argv.slice(2);
 if(!['--preview','--apply'].includes(mode)||!target||extra.length||(mode==='--apply'?!approval:approval!==undefined))throw new RankingUpdateError('Usage: update-draft-rankings.mjs --preview DRAFT | --apply DRAFT HASH');
 if(process.env.DRAFT_TEST_CONFIRM!==PROJECT)throw new RankingUpdateError('Set DRAFT_TEST_CONFIRM');
 db=new pg.Client(connectionConfig(process.env.DRAFT_TEST_DATABASE_URL));await db.connect();
 console.log(JSON.stringify(await updateRankings(db,target,{approval}),null,2));
}catch(e){console.error(e instanceof RankingUpdateError?e.message:'Ranking update failed; check TLS, project configuration and migration. Raw errors withheld.');console.error('After an uncertain connection loss, retry the identical apply command.');process.exitCode=1;}
finally{if(db)await db.end();}
