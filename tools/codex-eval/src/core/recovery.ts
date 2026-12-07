import path from "node:path";
import * as fs from "node:fs/promises";
import { fail,errorCode } from "../lib/errors.js";
import { canonical,digest,plain,readBytes,readJSON,removeFile,managed } from "../lib/files.js";
import { lock } from "../lib/lock.js";
import { type Metadata } from "./workspace.js";

function dead(pid:unknown):boolean{
  if(typeof pid!=="number"||!Number.isSafeInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return false;}catch(e){return errorCode(e)==="ESRCH";}
}
function unknown():never{fail("RECOVERY_REQUIRED","Interrupted operation has an uncertain state; credential files and recovery records retained.");}
function validHash(v:unknown):boolean{return v===null||typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);}
function sameJournal(a:Record<string,unknown>,b:Record<string,unknown>):boolean{
  const strip=(r:Record<string,unknown>)=>Object.fromEntries(Object.entries(r).filter(([k])=>k!=="token"));
  return canonical(strip(a))===canonical(strip(b));
}
// Only states proving that no child has started or all credential writes are complete
// are eligible for automatic cleanup. Other states require inspection, never guessing.
export async function recoverKnown(root:string,meta:Metadata):Promise<void>{
  const base=path.join(root,"bin","locks"),workspaceKey="workspace-"+meta.name.toLowerCase();
  const ownerPath=(key:string)=>path.join(base,key,"owner.json");
  const first=await readJSON(root,ownerPath(workspaceKey));
  if(!plain(first)||!dead(first.pid))return;
  const recovery=await lock(root,"recovery-"+meta.name.toLowerCase());
  try{
    const owner=await readJSON(root,ownerPath(workspaceKey));
    if(!plain(owner)||!dead(owner.pid))return;
    if(owner.workspace!==meta.name||owner.provider!==meta.provider||canonical(owner.mcp)!==canonical(meta.mcp))unknown();
    const phase=owner.phase;
    if(phase!=="prepared"&&phase!=="reclaimed"&&phase!=="complete")unknown();
    const keys=[...(meta.provider?["provider-"+meta.provider.toLowerCase()]:[]),...(meta.mcp.length?["mcp"]:[]),workspaceKey];
    const retained:string[]=[];
    for(const key of keys){
      const other=await readJSON(root,ownerPath(key));
      // Complete/reclaimed may have released an earlier resource lock before interruption.
      if(other===undefined&&phase!=="prepared"&&key!==workspaceKey){if(await managed(root,path.join(base,key),true))unknown();continue;}
      if(!plain(other)||!sameJournal(owner,other)||!dead(other.pid))unknown();
      retained.push(key);
    }
    const ws=path.join(root,meta.name,".codex");
    const checks:{shared:string;local:string;expected:unknown;copied:unknown}[]=[];
    if(meta.provider)checks.push({shared:path.join(root,"providers",meta.provider,"auth.json"),local:path.join(ws,"auth.json"),expected:phase==="prepared"?owner.authBefore:owner.authAfter,copied:phase==="prepared"?owner.authBefore:owner.authAfter});
    if(meta.mcp.length)checks.push({shared:path.join(root,"mcp",".credentials.json"),local:path.join(ws,".credentials.json"),expected:phase==="prepared"?owner.mcpBefore:owner.mcpAfter,copied:phase==="prepared"?owner.mcpPrepared:owner.mcpLocalAfter});
    for(const c of checks){
      if(!validHash(c.expected)||!validHash(c.copied)||digest(await readBytes(root,c.shared))!==c.expected)unknown();
      const local=digest(await readBytes(root,c.local));
      if(local!==null&&local!==c.copied)unknown();
    }
    for(const c of checks)await removeFile(root,c.local);
    for(const key of retained){
      const current=await readJSON(root,ownerPath(key));
      if(!plain(current)||!sameJournal(owner,current)||!dead(current.pid))unknown();
      await fs.rm(path.join(base,key),{recursive:true});
    }
    process.stderr.write("codex-eval: recovered a verified interrupted credential transaction.\n");
  }finally{await recovery.release();}
}
