import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
export const version='fantrax-20261210';
export const sources={
 NFL:['yg0olhfrmtj45dd6','2026–27 Reg Season – YTD',1380],
 MLB:['rk8bvnk3mulovx9a','Projected – Season (2027 league)',9935],
 NBA:['u1byx3qkmtj47ogg','2026–27 Reg Season – YTD',1288],
 EPL:['j08ymyupmtj415q3','2026–27 – YTD',719],
 PGA:['jlymb8f7mx5ivn1h','2026 – YTD',3880],
};
// RFC-style quoted CSV, including escaped quotes, commas and embedded newlines.
export function parseCSV(text){
 const rows=[];let row=[],field='',quoted=false;
 text=text.replace(/^\uFEFF/,'');
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}
  else if(!quoted&&(c===','||c==='\n'||c==='\r')){
   row.push(field);field='';
   if(c!==','){if(c==='\r'&&text[i+1]==='\n')i++;if(row.some(x=>x!==''))rows.push(row);row=[];}
  }else field+=c;
 }
 assert.ok(!quoted,'Unclosed CSV quote');
 if(field||row.length){row.push(field);rows.push(row);}
 const header=rows.shift();assert.ok(header&&new Set(header).size===header.length,'Invalid CSV header');
 for(const key of ['ID','Player','FPts'])assert.ok(header.includes(key),`Missing ${key}`);
 return rows.map(r=>{assert.equal(r.length,header.length,'CSV column count');return Object.fromEntries(header.map((h,i)=>[h,r[i]]));});
}
export async function loadRankings(){
 const result=[];
 for(const [sport,[league,label,count]] of Object.entries(sources)){
  const bytes=await readFile(new URL(`${version}/${sport}.csv`,import.meta.url)),rows=parseCSV(bytes.toString('utf8')),seen=new Set();
  assert.equal(rows.length,count,`${sport}: unexpected export size`);
  const players=rows.map(r=>{
   assert.match(r.ID,/^\*[a-z0-9]+\*$/);const id=r.ID.slice(1,-1);
   assert.ok(!seen.has(id),`${sport}: duplicate ID`);seen.add(id);
   assert.match(r.FPts,/^-?\d+(\.\d+)?$/);assert.ok(Number.isFinite(Number(r.FPts)));assert.ok(r.Player.trim());
   return {id,name:r.Player,points:r.FPts};
  });
  result.push({sport,league,label,checksum:createHash('sha256').update(bytes).digest('hex'),players});
 }
 return result;
}
const quote=s=>"'"+String(s).replaceAll("'","''")+"'";
export async function build(){
 const data=await loadRankings();
 let sql=`-- Generated from supplied Fantrax CSVs. Historical rankings remain unchanged.
begin;
create table draft.fantrax_rankings (
 version text not null, sport text not null, league_id text not null,
 external_player_id text not null, player_name text not null, points numeric not null,
 rank integer not null check(rank>0), source_label text not null, source_sha256 text not null,
 primary key(version,sport,league_id,external_player_id)
);
create table draft.draft_ranking_versions (
 draft_id uuid primary key references draft.drafts(id),
 version text not null check(version='${version}')
);
alter table draft.fantrax_rankings enable row level security;
alter table draft.draft_ranking_versions enable row level security;
revoke all on draft.fantrax_rankings,draft.draft_ranking_versions from public,anon,authenticated;
`;
 for(const s of data){
  sql+=`insert into draft.fantrax_rankings select ${quote(version)},${quote(s.sport)},${quote(s.league)},id,name,points,rank() over(order by points desc)::integer,${quote(s.label)},${quote(s.checksum)} from (values\n`;
  sql+=s.players.map(p=>`(${quote(p.id)},${quote(p.name)},${p.points}::numeric)`).join(',\n');
  sql+=') as input(id,name,points);\n';
 }
 const original=await readFile(new URL('../migrations/202611060001_startup_prospect_pool.sql',import.meta.url),'utf8');
 let fn=original.slice(original.indexOf('create or replace function public.draft_available_players(target uuid,sport_filter text,search_text text,after_player uuid,page_size integer,position_filter text)'),original.indexOf('create or replace function public.draft_available_players(target uuid,sport_filter text default'));
 const start=fn.indexOf('    select p.*,r.rank,coalesce(r.rank,2147483647) sort_rank,');
 const end=fn.indexOf('\n  ), anchor as',start);assert.ok(start>0&&end>start);
 fn=fn.slice(0,start)+`    select p.*,chosen.rank,coalesce(chosen.rank,2147483647) sort_rank,
      case when chosen.rank is null then '' else p.sport::text end sort_sport,lower(p.name) sort_name
    from pool p
    left join draft.draft_ranking_versions v on v.draft_id=p.draft_id
    left join unique_ranks r on r.sport=p.sport::text and r.name_key=p.name_key and p.identity_count=1
    left join draft.player_pool_entries e on e.import_id=p.import_id and e.player_id=p.player_id
    left join draft.player_source_ids s on s.id=e.source_id and s.provider='fantrax'
    left join draft.fantrax_rankings f on f.version=v.version and f.sport=p.sport::text and f.league_id=s.league_id and f.external_player_id=s.external_player_id
    cross join lateral (select case when p.prospect_catalog_id is not null then null when v.version is not null then f.rank else r.rank end rank) chosen`+fn.slice(end);
 fn=fn.replace("'ranking_snapshot','2026-09-29'","'ranking_snapshot',coalesce((select version from draft.draft_ranking_versions where draft_id=target),'2026-09-29')");
 sql+=fn+'\ncommit;\n';return sql;
}
if(process.argv[1]?.replaceAll('\\','/').endsWith('/build-fantrax-migration.mjs')){
 const path=new URL('../migrations/202612100001_fantrax_draft_rankings.sql',import.meta.url),sql=await build();
 if(process.argv.includes('--check'))assert.equal(await readFile(path,'utf8'),sql);
 else await writeFile(path,sql);
 console.log('PASS Fantrax ranking migration matches all five CSVs');
}
