import * as fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { fail, type Warning } from "../lib/errors.js";
import { managed,readJSON,writeJSON } from "../lib/files.js";
import { ensureRoot,mkdir } from "../lib/paths.js";
import { capture,npmCommand,isolatedEnv,type Command } from "../lib/process.js";
import { lock } from "../lib/lock.js";
const versionSchema=z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
export type Runtime={version:string;command:Command};
export async function versionAt(root:string,version:string):Promise<Runtime>{
  if(!versionSchema.safeParse(version).success)fail("INVALID_VERSION","Invalid runtime version.");
  const dir=path.join(root,"bin","versions",version,"node_modules","@openai","codex");
  const pkg=await readJSON(root,path.join(dir,"package.json"));
  const parsed=z.object({version:versionSchema,bin:z.object({codex:z.string()})}).safeParse(pkg);
  if(!parsed.success||parsed.data.version!==version)fail("RUNTIME_INVALID","Runtime package does not match version.");
  const file=path.resolve(dir,parsed.data.bin.codex);await managed(dir,file);
  const command={executable:process.execPath,args:[file]};
  const result=await capture(command,["--version"],root,isolatedEnv(root,path.join(root,"bin","version-probe")),15000);
  if(result.code!==0||result.stdout.trim()!=="codex-cli "+version)fail("RUNTIME_INVALID","Codex version verification failed.");
  return {version,command};
}
export async function currentRuntime(root:string):Promise<Runtime|null>{
  const pointer=await readJSON(root,path.join(root,"bin","current.json"));
  if(pointer===undefined)return null;
  const data=z.object({version:versionSchema}).safeParse(pointer);
  if(!data.success)fail("RUNTIME_INVALID","Invalid current runtime pointer.");
  return versionAt(root,data.data.version);
}
export async function updateRuntime(root:string):Promise<{runtime:Runtime;warnings:Warning[]}>{
  await ensureRoot(root);const lease=await lock(root,"runtime",300000);
  try{
    let old:Runtime|null=null;
    try{old=await currentRuntime(root);}catch{}
    try{
      const npm=await npmCommand();const env=isolatedEnv(root,path.join(root,"bin","version-probe"));
      const latest=await capture(npm,["view","@openai/codex@latest","version","--json"],root,env,30000);
      if(latest.code!==0)fail("NPM_QUERY_FAILED","npm latest query failed.");
      const version=versionSchema.parse(JSON.parse(latest.stdout));
      if(old?.version===version)return {runtime:old,warnings:[]};
      const versions=path.join(root,"bin","versions");await mkdir(root,versions);
      const final=path.join(versions,version);
      if(!await managed(root,final,true)){
        const staging=await fs.mkdtemp(path.join(versions,".install-"));
        try{
          const result=await capture(npm,["install","--prefix",staging,"--no-audit","--no-fund","--no-save","--package-lock=false","@openai/codex@"+version],root,env,240000);
          if(result.code!==0)fail("NPM_INSTALL_FAILED","Official Codex installation failed.");
          const pkg=path.join(staging,"node_modules","@openai","codex","bin","codex.js");
          await managed(staging,pkg);
          const check=await capture({executable:process.execPath,args:[pkg]},["--version"],root,env,15000);
          if(check.code!==0||check.stdout.trim()!=="codex-cli "+version)fail("RUNTIME_INVALID","Staged Codex version verification failed.");
          await fs.rename(staging,final);
        }finally{await fs.rm(staging,{recursive:true,force:true});}
      }
      const runtime=await versionAt(root,version);
      await writeJSON(root,path.join(root,"bin","current.json"),{version});
      return {runtime,warnings:[]};
    }catch{
      if(old)return {runtime:old,warnings:[{code:"CODEX_UPDATE_FAILED",message:"Update failed; using verified Codex "+old.version+"."}]};
      fail("CODEX_UNAVAILABLE","Could not install or verify an official Codex runtime.");
    }
  }finally{await lease.release();}
}
