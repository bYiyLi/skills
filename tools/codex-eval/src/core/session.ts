import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { createZstdDecompress } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { PassThrough } from "node:stream";
import { fail,isMissing,errorCode } from "../lib/errors.js";
import { managed,plain } from "../lib/files.js";
import { entries } from "../lib/paths.js";
import { metadata } from "./workspace.js";
type Summary={id:string|null;title:string|null;createdAt:string|null;updatedAt:string|null;model:string|null;codexVersion:string|null;path:string;sizeBytes:number;archived:boolean;error?:"SESSION_PARSE_FAILED"|"SESSION_ID_CONFLICT"};
const string=(v:unknown):string|null=>typeof v==="string"&&v.length?v:null;
const timestamp=(v:unknown):string|null=>typeof v==="string"&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
async function scanFile(root:string,file:string,archived:boolean,live:boolean,isolateErrors:boolean):Promise<Summary>{
  await managed(root,file);
  const stat=await fs.stat(file);
  const source=createReadStream(file);
  const output=new PassThrough();
  const pumping=(file.endsWith(".zst")?pipeline(source,createZstdDecompress(),output):pipeline(source,output));
  // Attach a handler immediately; await it after line consumption.
  pumping.catch(()=>{});
  const reader=createInterface({input:output,crlfDelay:Infinity});
  const result:Summary={id:null,title:null,createdAt:null,updatedAt:null,model:null,codexVersion:null,path:file,sizeBytes:stat.size,archived};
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
        result.codexVersion=string(p.cli_version)??result.codexVersion;result.title=string(p.title)??result.title;
      }
      if(item.type==="turn_context")result.model=string(p.model)??result.model;
      if(item.type==="event_msg"&&p.type==="thread_name_updated")result.title=string(p.thread_name)??result.title;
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
async function walk(root:string,dir:string,archived:boolean,out:Summary[],live:boolean,isolateErrors:boolean){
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
    const out:Summary[]=[];
    try{
      await walk(root,path.join(root,name,".codex","sessions"),false,out,live,isolateErrors);
      await walk(root,path.join(root,name,".codex","archived_sessions"),true,out,live,isolateErrors);
      // Same ID in both trees may signal a move during scanning.
      const seen=new Set<string>();
      for(const s of out)if(s.id){if(seen.has(s.id))fail("SESSION_DUPLICATE","Duplicate native session ID.");seen.add(s.id);}
      return out.sort((a,b)=>(b.updatedAt??"").localeCompare(a.updatedAt??"")||a.path.localeCompare(b.path));
    }catch(e){if(attempt===0&&(isMissing(e)||(e instanceof Error&&"code" in e&&["SESSION_DUPLICATE","SESSION_MOVED"].includes(String(e.code)))))continue;throw e;}
  }
  fail("SESSION_SCAN_FAILED","Session scan failed.");
}
