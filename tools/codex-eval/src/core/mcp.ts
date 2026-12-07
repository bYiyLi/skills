import path from "node:path";
import { createHash } from "node:crypto";
import { fail } from "../lib/errors.js";
import { canonical,plain,readJSON } from "../lib/files.js";
import { type Config } from "./config.js";
type RecordMap=Record<string,Record<string,unknown>>;
export function nativeKey(name:string,url:string):string{
  return name+"|"+createHash("sha256").update(JSON.stringify({headers:{},type:"http",url})).digest("hex").slice(0,16);
}
export async function credentials(root:string,file:string):Promise<RecordMap>{
  const data=await readJSON(root,file,{});
  if(!plain(data)||Object.values(data).some(v=>!plain(v)))fail("INVALID_CREDENTIALS","Invalid MCP credential store.");
  return Object.assign(Object.create(null),data) as RecordMap;
}
function matchesName(v:Record<string,unknown>,name:string,config:Config):boolean{
  return typeof config.url==="string"&&v.server_url===config.url&&(v.server_name===name||v.server_name==="local:"+name)&&!v.executor_owned;
}
function matchesIdentity(v:Record<string,unknown>,name:string,config:Config):boolean{
  if(!matchesName(v,name,config)||typeof v.client_id!=="string"||!v.client_id||typeof v.access_token!=="string")return false;
  // Codex stores the original client ID, issuer and granted scopes, not a password or user label.
  const explicit=config.oauth_client_id??config.oauth?.client_id;
  const issuer=config.oauth?.issuer;
  const scopes=config.scopes??config.oauth?.scopes;
  if(explicit!==undefined&&v.client_id!==explicit)return false;
  if(issuer!==undefined&&v.issuer!==issuer)return false;
  if(Array.isArray(scopes)&&(!Array.isArray(v.scopes)||scopes.some(s=>!(v.scopes as unknown[]).includes(s))))return false;
  return true;
}
export function selectCredentials(store:RecordMap,selected:Record<string,Config>):RecordMap{
  const result:RecordMap=Object.create(null);
  for(const [name,cfg] of Object.entries(selected)){
    if(typeof cfg.url!=="string")continue;
    const rows=Object.entries(store).filter(([,v])=>matchesName(v,name,cfg));
    if(rows.length>1)fail("MCP_CREDENTIAL_AMBIGUOUS","Multiple native credential records for MCP "+name+".");
    if(rows.length){
      const [key,value]=rows[0];
      if(!matchesIdentity(value,name,cfg))fail("MCP_CREDENTIAL_CONFLICT","Credential identity does not match MCP "+name+".");
      result[key]=value;
    }
  }
  return result;
}
export function mergeCredentials(original:RecordMap,prepared:RecordMap,after:RecordMap,selected:Record<string,Config>):RecordMap{
  const matching=selectCredentials(after,selected);
  if(Object.keys(after).some(key=>!Object.hasOwn(matching,key)))fail("MCP_UNRELATED_CREDENTIAL","Unrelated workspace credentials were created; retained rather than discarded.");
  const result:RecordMap=Object.assign(Object.create(null),original);
  for(const key of Object.keys(prepared))delete result[key];
  for(const [key,v] of Object.entries(matching)){
    if(Object.hasOwn(result,key)&&canonical(result[key])!==canonical(v))fail("MCP_CREDENTIAL_CONFLICT","Native credential key conflicts with another record.");
    // A refresh must retain its original OAuth identity. A deliberate native login can establish a new record.
    const old=Object.values(prepared).find(x=>x.server_name===v.server_name&&x.server_url===v.server_url);
    if(old&&(old.client_id!==v.client_id||old.issuer!==v.issuer))fail("MCP_CREDENTIAL_IDENTITY_CHANGED","MCP credential identity changed; retained for inspection.");
    result[key]=v;
  }
  return result;
}
export function removeMatching(store:RecordMap,name:string,cfg:Config):RecordMap{
  const result:RecordMap=Object.assign(Object.create(null),store);
  for(const [k,v] of Object.entries(result))if(matchesName(v,name,cfg)){
    if(!matchesIdentity(v,name,cfg))fail("MCP_CREDENTIAL_CONFLICT","MCP credential identity differs from configuration.");
    delete result[k];
  }
  return result;
}
export function sharedMcpSelection(actual:Record<string,Config>,shared:Record<string,Config>,names:string[],global:Record<string,string>,local:Record<string,string>):Record<string,Config>{
  const selected:Record<string,Config>=Object.create(null);
  for(const name of names){
    if(!Object.hasOwn(actual,name)||!Object.hasOwn(shared,name))fail("MCP_CONFIG_CHANGED","Selected MCP configuration is absent: "+name);
    if(canonical(actual[name])!==canonical(shared[name]))fail("MCP_CONFIG_CHANGED","Selected MCP configuration differs from shared identity: "+name);
    const c=actual[name];
    // Env-backed HTTP credentials/headers must resolve to the same identity in both environments.
    const vars=[c.bearer_token_env_var,...Object.values(c.env_http_headers??{})].filter(v=>typeof v==="string");
    if(vars.some(v=>global[v]!==local[v]))fail("MCP_ENV_CONFLICT","MCP authentication environment differs from shared configuration: "+name);
    selected[name]=c;
  }
  return selected;
}
