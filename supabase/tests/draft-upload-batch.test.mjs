import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {draftUploadDue} from './backup-export.mjs';
const db=await PGlite.create();
try{
 await db.exec(`create schema draft; create schema backup;
 create table draft.drafts(id int,status text);
 insert into draft.drafts values(1,'running');
 create table backup.draft_checkpoints(id int,draft_id int default 1,terminal boolean default false,
   completed_rounds jsonb default '[1]',created_at timestamptz default now());
 create table backup.receipts(checkpoint_id int);`);
 const due=async(n,expected,batch=true)=>assert.deepEqual(await draftUploadDue(db,batch),{pending:n,due:expected});
 await due(0,false);
 await db.exec("insert into backup.draft_checkpoints(id,completed_rounds) values(0,'[]')");
 await due(1,true);
 await db.exec('insert into backup.receipts values(0); insert into backup.draft_checkpoints(id) select generate_series(1,4)');
 await due(4,false);await due(4,true,false);
 await db.exec('insert into backup.draft_checkpoints(id) values(5)');
 await due(5,true);
 await db.exec("insert into backup.receipts select generate_series(1,4); update draft.drafts set status='paused'");
 await due(1,true);
 await db.exec("update draft.drafts set status='running'; update backup.draft_checkpoints set created_at=now()-interval '21 minutes'");
 await due(1,true);
 await db.exec('update backup.draft_checkpoints set created_at=now(),terminal=true');
 await due(1,true);
 await db.exec('insert into backup.receipts values(5)');
 await due(0,false);
 console.log('PASS initial, batched, manual, paused, aged, terminal and acknowledged checkpoints');
}finally{await db.close();}
