import path from "node:path";
import { fail } from "../lib/errors.js";
import { managed,plain,writeJSON,readBytes } from "../lib/files.js";
import { validateName } from "../lib/paths.js";
import { lock } from "../lib/lock.js";
import { capture,inherit } from "../lib/process.js";
import { currentRuntime } from "../core/runtime.js";
import { executionEnv } from "../core/environment.js";
import { providerConfig,providerList,validateAuth } from "../core/provider.js";
import { readConfig,mcpServers } from "../core/config.js";
import { credentials,removeMatching } from "../core/mcp.js";
export { providerList };
const overrides=["-c",'cli_auth_credentials_store="file"',"-c",'mcp_oauth_credentials_store="file"'];
async function runtime(root:string){const rt=await currentRuntime(root);if(!rt)fail("CODEX_UNAVAILABLE","Initialize a workspace to install Codex first.");return rt;}
export async function providerAuth(root:string,name:string,action:"login"|"status"|"logout",args:string[]){
  const rt=await runtime(root),p=await providerConfig(root,name);
  const lease=await lock(root,"provider-"+name.toLowerCase());
  try{
    validateAuth(await readBytes(root,path.join(p.dir,"auth.json")));
    // Do not expose arbitrary native config overrides at the shared resource entry.
    if(args.some(v=>v==="-c"||v.startsWith("--config")||v==="-p"||v.startsWith("--profile")||v.startsWith("-c")))fail("CODEX_BOUNDARY_CONFLICT","Provider auth cannot override the managed credential store.");
    const env=await executionEnv(root,p.dir,p.dir);
    return await inherit(rt.command,[...overrides,...(action==="status"?["login","status"]:[action]),...args],p.dir,env);
  }finally{await lease.release();}
}
function safeEntry(entry:unknown,name?:string):Record<string,unknown>{
  if(!plain(entry))fail("MCP_OUTPUT_INVALID","Invalid native MCP query result.");
  const transport=plain(entry.transport)?entry.transport:{};
  const type=transport.type;
  return {name:typeof entry.name==="string"?entry.name:name??null,enabled:typeof entry.enabled==="boolean"?entry.enabled:null,transport:{type:["stdio","streamable_http","http"].includes(String(type))?type:null},auth_status:["unsupported","not_logged_in","logged_in","oauth","bearer_token","notLoggedIn","loggedIn"].includes(String(entry.auth_status))?entry.auth_status:null,startup_timeout_sec:typeof entry.startup_timeout_sec==="number"?entry.startup_timeout_sec:null,tool_timeout_sec:typeof entry.tool_timeout_sec==="number"?entry.tool_timeout_sec:null};
}
export async function mcpAction(root:string,action:"list"|"get"|"login"|"logout",name?:string,args:string[]=[]):Promise<unknown>{
  const dir=path.join(root,"mcp"),cfg=await readConfig(root,path.join(dir,"config.toml"),action!=="list"),servers=mcpServers(cfg);
  if(name){validateName(name);if(!Object.hasOwn(servers,name))fail("MCP_NOT_FOUND","MCP service not found.");}
  if(action==="list"&&!await managed(root,dir,true))return [];
  const lease=await lock(root,"mcp");
  try{
    if(action==="logout"){
      const file=path.join(dir,".credentials.json"),before=await credentials(root,file),after=removeMatching(before,name!,servers[name!]);
      if(Object.keys(before).length!==Object.keys(after).length)await writeJSON(root,file,after);
      return {name,removed:Object.keys(before).length-Object.keys(after).length};
    }
    const rt=await runtime(root),env=await executionEnv(root,dir,dir);
    if(action==="login"){
      if(args.some(v=>v==="-c"||v.startsWith("--config")||v==="-p"||v.startsWith("--profile")||v.startsWith("-c")))fail("CODEX_BOUNDARY_CONFLICT","MCP login cannot override credential storage.");
      return await inherit(rt.command,[...overrides,"mcp","login",name!,...args],dir,env);
    }
    const result=await capture(rt.command,[...overrides,"mcp",action,...(name?[name]:[]),"--json"],dir,env,60000);
    if(result.code!==0)fail("MCP_QUERY_FAILED","Native MCP query failed; output withheld to protect secrets.");
    let value:unknown;try{value=JSON.parse(result.stdout);}catch{fail("MCP_OUTPUT_INVALID","Native MCP query did not return JSON.");}
    if(action==="list"){if(!Array.isArray(value))fail("MCP_OUTPUT_INVALID","Native MCP list did not return an array.");return value.map(v=>safeEntry(v));}
    return safeEntry(value,name);
  }finally{await lease.release();}
}
