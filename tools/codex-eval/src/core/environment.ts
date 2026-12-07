import path from "node:path";
import { z } from "zod";
import { fail } from "../lib/errors.js";
import { readJSON } from "../lib/files.js";
import { isolatedEnv } from "../lib/process.js";
const reserved=new Set(["HOME","USERPROFILE","CODEX_HOME","HOMEDRIVE","HOMEPATH","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_CACHE_HOME","APPDATA","LOCALAPPDATA","PATH","PATHEXT","SYSTEMROOT","WINDIR","COMSPEC","NODE_OPTIONS","NODE_PATH","BASH_ENV","ENV","LD_PRELOAD","DYLD_INSERT_LIBRARIES"]);
const namePattern=/^[A-Za-z_][A-Za-z0-9_]*$/;
type Entry={source:"global"|"local";configured:boolean};
export async function environment(root:string,workspace?:string){
  const globalFile=path.join(root,"env.json"),localFile=workspace?path.join(workspace,"env.json"):null;
  const parse=async(file:string,local:boolean)=>{
    const obj=await readJSON(root,file,{});
    const parsed=z.record(z.string(),local?z.string().nullable():z.string()).safeParse(obj);
    if(!parsed.success)fail("INVALID_ENV","Invalid environment configuration.");
    const seen=new Set<string>();
    for(const [k,v] of Object.entries(parsed.data)){
      const normalized=k.toUpperCase();
      if(!namePattern.test(k)||reserved.has(normalized)||seen.has(normalized)|| (typeof v==="string"&&v.includes("\0")))fail("INVALID_ENV","Reserved, invalid or case-conflicting environment key: "+k);
      seen.add(normalized);
    }
    return parsed.data;
  };
  const global=await parse(globalFile,false),local=localFile?await parse(localFile,true):{};
  const values:Record<string,string>=Object.create(null),variables:Record<string,Entry>=Object.create(null);
  const names=new Map<string,string>();
  for(const [source,obj] of [["global",global],["local",local]] as const){
    for(const [k,v] of Object.entries(obj)){
      const normalized=k.toUpperCase(),previous=names.get(normalized);
      if(previous&&previous!==k)fail("INVALID_ENV","Case-conflicting environment keys: "+k);
      names.set(normalized,k);variables[k]={source,configured:v!==null};
      if(v===null)delete values[k];else values[k]=v;
    }
  }
  return {globalFile,localFile,variables,values,globalValues:global as Record<string,string>};
}
export async function executionEnv(root:string,home:string,codexHome:string,workspace?:string):Promise<NodeJS.ProcessEnv>{
  const e=await environment(root,workspace);
  return {...isolatedEnv(home,codexHome),...e.values};
}
