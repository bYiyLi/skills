import * as fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fail,errorCode } from "./errors.js";
import { managed,writeJSON,readJSON,plain } from "./files.js";
import { mkdir } from "./paths.js";
export type Lock={dir:string; update:(record:Record<string,unknown>)=>Promise<void>; release:()=>Promise<void>};
export async function lock(root:string,name:string,waitMs=120000):Promise<Lock>{
  const base=path.join(root,"bin","locks");await mkdir(root,base);
  const dir=path.join(base,name); const deadline=Date.now()+waitMs;
  while(true){
    await managed(root,dir,true);
    try{await fs.mkdir(dir,{mode:0o700});break;}catch(e){
      if(errorCode(e)!=="EEXIST")throw e;
      const owner=await readJSON(root,path.join(dir,"owner.json"));
      if(plain(owner)&&typeof owner.pid==="number"){
        try{process.kill(owner.pid,0);}catch(err){if(errorCode(err)==="ESRCH")fail("RECOVERY_REQUIRED","Previous lock owner is no longer running; inspect retained recovery record: "+name);}
      }
      if(Date.now()>=deadline)fail("RESOURCE_BUSY","Managed resource is locked: "+name);
      await sleep(100);
    }
  }
  const token=randomUUID();const file=path.join(dir,"owner.json");
  await writeJSON(root,file,{phase:"acquired",pid:process.pid,token});
  const verify=async()=>{const owner=await readJSON(root,file);if(!plain(owner)||owner.token!==token||owner.pid!==process.pid)fail("LOCK_OWNERSHIP_LOST","Managed lock ownership changed.");};
  const update=async(record:Record<string,unknown>)=>{await verify();await writeJSON(root,file,{...record,pid:process.pid,token});};
  return {dir,update,release:async()=>{await verify();await fs.rm(dir,{recursive:true});}};
}
