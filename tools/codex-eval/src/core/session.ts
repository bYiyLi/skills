import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { createZstdDecompress } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { fail,isMissing,errorCode } from "../lib/errors.js";
import { managed,plain } from "../lib/files.js";
import { entries } from "../lib/paths.js";
import { metadata } from "./workspace.js";
type Summary={id:string|null;title:string|null;createdAt:string|null;updatedAt:string|null;model:string|null;codexVersion:string|null;path:string;sizeBytes:number;archived:boolean;error?:"SESSION_PARSE_FAILED"|"SESSION_ID_CONFLICT"};
type ScannedSummary=Summary;
const string=(v:unknown):string|null=>typeof v==="string"&&v.length?v:null;
const timestamp=(v:unknown):string|null=>typeof v==="string"&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const titleValue=(v:unknown):string|null=>typeof v==="string"&&v.trim().length?v.trim():null;
async function legacyIndexNames(root:string,dir:string,ids:string[]):Promise<Map<string,string>>{
  const names=new Map<string,string>();if(!ids.length)return names;
  const file=path.join(dir,"session_index.jsonl");let text:string;
  try{await managed(root,file);text=await fs.readFile(file,"utf8");}
  catch(error){if(isMissing(error))return names;throw error;}
  const wanted=new Set(ids);const latest=new Map<string,{name:string;updatedAt:number|null}>();
  for(const line of text.split("\n")){
    if(!line.trim())continue;let row:unknown;try{row=JSON.parse(line);}catch{continue;}
    if(!plain(row))continue;const id=string(row.id),name=titleValue(row.thread_name),updated=timestamp(row.updated_at);
    if(id&&name&&wanted.has(id)){
      const updatedAt=updated?Date.parse(updated):null,current=latest.get(id);
      if(!current||(updatedAt!==null&&(current.updatedAt===null||updatedAt>=current.updatedAt))||(updatedAt===null&&current.updatedAt===null))latest.set(id,{name,updatedAt});
    }
  }
  for(const [id,value] of latest)names.set(id,value.name);
  return names;
}
async function nativeDisplayTitles(root:string,workspaceName:string,ids:string[]):Promise<Map<string,string|null>>{
  const titles=new Map<string,string|null>();if(!ids.length)return titles;
  const dir=path.join(root,workspaceName,".codex");await managed(root,dir);
  const indexNames=await legacyIndexNames(root,dir,ids);
  const files=(await fs.readdir(dir,{withFileTypes:true}))
    .filter(entry=>entry.isFile()&&/^state_\d+\.sqlite$/.test(entry.name))
    .sort((a,b)=>Number(b.name.match(/^state_(\d+)\.sqlite$/)?.[1]??0)-Number(a.name.match(/^state_(\d+)\.sqlite$/)?.[1]??0));
  for(const entry of files){
    const file=path.join(dir,entry.name);await managed(root,file);let database:DatabaseSync|undefined;
    try{
      database=new DatabaseSync(file,{readOnly:true});
      const columns=new Set((database.prepare("PRAGMA table_info(threads)").all() as Array<{name?:unknown}>).map(row=>String(row.name??"")));
      if(!columns.has("id"))continue;
      const selected=["id",...(columns.has("history_mode")?["history_mode"]:[]),...(columns.has("title")?["title"]:[]),...(columns.has("name")?["name"]:[]),...(columns.has("preview")?["preview"]:[]),...(columns.has("first_user_message")?["first_user_message"]:[])];
      const query=database.prepare("SELECT "+selected.join(",")+" FROM threads WHERE id = ?");
      for(const id of ids){
        if(titles.has(id))continue;
        const row=query.get(id) as Record<string,unknown>|undefined;if(!row)continue;
        const mode=columns.has("history_mode")?string(row.history_mode)??"legacy":"legacy";
        const rawPreview=typeof row.preview==="string"?row.preview:typeof row.first_user_message==="string"?row.first_user_message:"";
        const preview=rawPreview.trim()||"(no message yet)";
        if(mode==="paginated"){
          // Codex's session picker renders thread.name, falling back to thread.preview.
          titles.set(id,titleValue(row.name)??preview);
        }else if(mode==="legacy"){
          // Legacy titles equal to the first user message are not promoted to names.
          const title=titleValue(row.title);
          const first=typeof row.first_user_message==="string"?row.first_user_message.trim():null;
          const distinctTitle=title&&title!==first?title:null;
          const stored=distinctTitle??indexNames.get(id)??null;
          titles.set(id,stored&&stored!==preview?stored:preview);
        }else{
          const stored=titleValue(row.name)??indexNames.get(id)??null;
          titles.set(id,stored??preview);
        }
      }
    }catch(error){
      const code=errorCode(error)??(error instanceof Error&&"code" in error?String(error.code):"");
      if(isMissing(error)||code.startsWith("ERR_SQLITE_"))continue;
      throw error;
    }finally{database?.close();}
  }
  for(const id of ids)if(!titles.has(id))titles.set(id,indexNames.get(id)??null);
  return titles;
}
async function scanFile(root:string,file:string,archived:boolean,live:boolean,isolateErrors:boolean):Promise<ScannedSummary>{
  await managed(root,file);
  const stat=await fs.stat(file);
  const source=createReadStream(file);
  const output=new PassThrough();
  const pumping=(file.endsWith(".zst")?pipeline(source,createZstdDecompress(),output):pipeline(source,output));
  // Attach a handler immediately; await it after line consumption.
  pumping.catch(()=>{});
  const reader=createInterface({input:output,crlfDelay:Infinity});
  const result:ScannedSummary={id:null,title:null,createdAt:null,updatedAt:null,model:null,codexVersion:null,path:file,sizeBytes:stat.size,archived};
  let lastByte:number|undefined;output.on("data",(chunk:Buffer)=>{if(chunk.length)lastByte=chunk[chunk.length-1];});
  function consume(line:string){
      if(!line.trim())return;
      let item:unknown;
      try{item=JSON.parse(line);}catch{fail("SESSION_PARSE_FAILED","Invalid JSONL record in session file.");}
      if(!plain(item))fail("SESSION_PARSE_FAILED","Invalid session record.");
      const t=timestamp(item.timestamp);
      if(t&&(!result.updatedAt||t>result.updatedAt))result.updatedAt=t;
      if(!plain(item.payload))return;
      const p=item.payload;
      if(item.type==="session_meta"){
        const id=string(p.id);if(result.id&&id&&id!==result.id)fail("SESSION_ID_CONFLICT","Conflicting native session IDs.");
        result.id=id??result.id;result.createdAt=timestamp(p.timestamp)??result.createdAt;
        result.codexVersion=string(p.cli_version)??result.codexVersion;
      }
      if(item.type==="turn_context")result.model=string(p.model)??result.model;
  }
  try{
    let pending:string|undefined;
    for await(const line of reader){if(pending!==undefined)consume(pending);pending=line;}
    await pumping;
    if(pending!==undefined&&(!live||archived||file.endsWith(".zst")||lastByte===10))consume(pending);
    const end=await fs.stat(file);if(end.ino!==stat.ino||end.dev!==stat.dev)fail("SESSION_MOVED","Session file changed identity during scan.");result.sizeBytes=end.size;return result;
  }catch(error){
    const code=errorCode(error)??"";
    // Web can report a damaged file without hiding unrelated sessions. Path,
    // directory and identity-change failures remain strict, as does the CLI.
    if(!isolateErrors||!(code==="SESSION_PARSE_FAILED"||code==="SESSION_ID_CONFLICT"||(file.endsWith(".zst")&&/ZSTD/i.test(code))))throw error;
    const end=await fs.stat(file);if(end.ino!==stat.ino||end.dev!==stat.dev)fail("SESSION_MOVED","Session file changed identity during scan.");
    if(code==="SESSION_ID_CONFLICT")result.id=null;
    return {...result,sizeBytes:end.size,error:code==="SESSION_ID_CONFLICT"?"SESSION_ID_CONFLICT":"SESSION_PARSE_FAILED"};
  }finally{reader.close();source.destroy();output.destroy();await pumping.catch(()=>{});}
}
async function walk(root:string,dir:string,archived:boolean,out:ScannedSummary[],live:boolean,isolateErrors:boolean){
  for(const name of await entries(root,dir)){
    const f=path.join(dir,name);await managed(root,f);
    const st=await fs.lstat(f);
    if(st.isDirectory())await walk(root,f,archived,out,live,isolateErrors);
    else if(st.isFile()&&/\.jsonl(?:\.zst)?$/.test(name))out.push(await scanFile(root,f,archived,live,isolateErrors));
  }
}
export async function sessions(root:string,name:string,live=false,isolateErrors=false):Promise<Summary[]>{
  await metadata(root,name);
  for(let attempt=0;attempt<2;attempt++){
    const out:ScannedSummary[]=[];
    try{
      await walk(root,path.join(root,name,".codex","sessions"),false,out,live,isolateErrors);
      await walk(root,path.join(root,name,".codex","archived_sessions"),true,out,live,isolateErrors);
      // Same ID in both trees may signal a move during scanning.
      const seen=new Set<string>();
      for(const s of out)if(s.id){if(seen.has(s.id))fail("SESSION_DUPLICATE","Duplicate native session ID.");seen.add(s.id);}
      const nativeTitles=await nativeDisplayTitles(root,name,out.flatMap(s=>s.id?[s.id]:[]));
      for(const s of out)s.title=s.id?nativeTitles.get(s.id)??null:null;
      return out.sort((a,b)=>(b.updatedAt??"").localeCompare(a.updatedAt??"")||a.path.localeCompare(b.path));
    }catch(e){if(attempt===0&&(isMissing(e)||(e instanceof Error&&"code" in e&&["SESSION_DUPLICATE","SESSION_MOVED"].includes(String(e.code)))))continue;throw e;}
  }
  fail("SESSION_SCAN_FAILED","Session scan failed.");
}
