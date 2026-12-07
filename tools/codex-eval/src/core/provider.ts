import path from "node:path";
import { fail } from "../lib/errors.js";
import { plain,readBytes } from "../lib/files.js";
import { entries,validateName } from "../lib/paths.js";
import { type Config,readConfig,identity } from "./config.js";
export async function providerConfig(root:string,name:string){
  validateName(name);
  const dir=path.join(root,"providers");
  if(!(await entries(root,dir)).includes(name))fail("PROVIDER_NOT_FOUND","Provider not found.");
  return {dir:path.join(dir,name),config:await readConfig(root,path.join(dir,name,"config.toml"),true)};
}
export async function providerList(root:string){
  const dir=path.join(root,"providers");const result=[];
  for(const name of await entries(root,dir)){
    if(name.startsWith("."))continue;
    const p=await providerConfig(root,name);
    const modelProvider=typeof p.config.model_provider==="string"?p.config.model_provider:"openai";
    result.push({name,modelProvider,authConfigured:(await readBytes(root,path.join(p.dir,"auth.json")))!==null});
  }
  return result.sort((a,b)=>a.name.localeCompare(b.name));
}
export function assertProviderIdentity(shared:Config,actual:Config,project:Config,values:Record<string,string>,hasAuth:boolean){
  if(identity(shared)!==identity(actual))fail("PROVIDER_CONFIG_CHANGED","Workspace provider identity differs from shared configuration.");
  for(const k of ["model_provider","model_providers","forced_login_method","forced_chatgpt_workspace_id","chatgpt_base_url","profile","profiles"]){
    if(k in project)fail("PROVIDER_CONFIG_CONFLICT","Project config can override shared provider identity.");
  }
  if(actual.profile!==undefined||actual.profiles!==undefined)fail("PROVIDER_CONFIG_CONFLICT","Profiles with shared authentication require separate identity verification.");
  const provider=actual.model_providers?.[actual.model_provider??"openai"];
  if(hasAuth){
    const authVars=["OPENAI_API_KEY","CODEX_API_KEY","CHATGPT_API_KEY",provider?.env_key].filter(v=>typeof v==="string");
    if(authVars.some(v=>Object.keys(values).some(k=>k.toUpperCase()===v.toUpperCase()))||provider?.experimental_bearer_token!==undefined||provider?.auth!==undefined)fail("PROVIDER_AUTH_CONFLICT","File credentials conflict with configured authentication environment.");
  }
}
export function validateAuth(data:Buffer|null):void{
  if(!data)return;
  try{if(!plain(JSON.parse(data.toString("utf8"))))throw new Error();}catch{fail("INVALID_AUTH","Invalid native auth.json; retained for recovery.");}
}
