import path from "node:path";
import * as fs from "node:fs/promises";
import { z } from "zod";
import { fail, type Warning } from "../lib/errors.js";
import { managed,readJSON,writeJSON,canonical } from "../lib/files.js";
import { entries,validateName,checkName,ensureRoot,mkdir,reserved } from "../lib/paths.js";
import { lock } from "../lib/lock.js";
import { currentRuntime,updateRuntime } from "./runtime.js";
import { environment } from "./environment.js";
import { providerConfig } from "./provider.js";
import { readConfig,writeConfig,fileStores,mcpServers,identity } from "./config.js";
const metadataSchema=z.object({name:z.string(),desc:z.string().trim().min(1),createdAt:z.iso.datetime({offset:true}),provider:z.string().nullable(),mcp:z.array(z.string())}).strict();
export type Metadata=z.infer<typeof metadataSchema>;
export async function metadata(root:string,name:string):Promise<Metadata>{
  validateName(name,true);const ws=path.join(root,name);
  const actual=await entries(root,root);
  if(!actual.includes(name))fail("WORKSPACE_NOT_FOUND","Workspace not found.");
  const parsed=metadataSchema.safeParse(await readJSON(root,path.join(ws,"workspace.json")));
  if(!parsed.success||parsed.data.name!==name)fail("INVALID_WORKSPACE","Workspace is incomplete or metadata is invalid.");
  if(parsed.data.provider)validateName(parsed.data.provider);
  for(const n of parsed.data.mcp)validateName(n);
  for(const d of [".codex","project"])if(!await managed(root,path.join(ws,d),true)||!(await fs.lstat(path.join(ws,d))).isDirectory())fail("INVALID_WORKSPACE","Workspace directory missing.");
  return parsed.data;
}
export async function resourceConfig(root:string,provider:string|null,mcp:string[]){
  let config=provider?(await providerConfig(root,provider)).config:{};
  const selected:Record<string,unknown>=Object.create(null);
  if(mcp.length){
    const all=mcpServers(await readConfig(root,path.join(root,"mcp","config.toml"),true));
    for(const name of mcp){validateName(name);if(!Object.hasOwn(all,name))fail("MCP_NOT_FOUND","Shared MCP server not found: "+name);selected[name]=all[name];}
  }
  if(Object.keys(mcpServers(config)).length)fail("PROVIDER_MCP_CONFLICT","Provider config may not define MCP services; use shared MCP config.");
  config=fileStores({...config,mcp_servers:selected});
  return config;
}
export async function info(root:string,name:string,extra:Warning[]=[]){
  const data=await metadata(root,name),ws=path.join(root,name),warnings=[...extra];
  let version:string|null=null;
  try{version=(await currentRuntime(root))?.version??null;}catch{}
  if(!version)warnings.push({code:"CODEX_UNAVAILABLE",message:"No verified Codex runtime."});
  const config=await readConfig(root,path.join(ws,".codex","config.toml"),true);
  try{
    const expected=await resourceConfig(root,data.provider,data.mcp);
    if(data.provider&&identity(config)!==identity(expected))warnings.push({code:"PROVIDER_CONFIG_CHANGED",message:"Workspace provider config differs from shared identity."});
    if(canonical(mcpServers(config))!==canonical(mcpServers(expected)))warnings.push({code:"MCP_CONFIG_CHANGED",message:"Workspace MCP configuration differs from selected resources."});
  }catch{warnings.push({code:"RESOURCE_UNAVAILABLE",message:"Referenced shared resources could not be verified."});}
  const e=await environment(root,ws);
  return {...data,path:ws,codex:{version,command:["npx","-y","codex-eval","codex",name]},global:{home:ws,codexHome:path.join(ws,".codex"),config:".codex/config.toml",agents:".codex/AGENTS.md",skills:".agents/skills/"},project:{path:path.join(ws,"project"),config:"project/.codex/config.toml",agents:"project/AGENTS.md",skills:"project/.agents/skills/"},env:{globalFile:e.globalFile,localFile:e.localFile,variables:e.variables},sessions:{path:".codex/sessions/",archivedPath:".codex/archived_sessions/"},warnings};
}
export async function init(root:string,name:string,desc:string,provider:string|null,mcp:string[]){
  validateName(name,true);if(!desc.trim())fail("INVALID_DESC","Description must be nonempty.");
  if(new Set(mcp.map(n=>n.toLowerCase())).size!==mcp.length)fail("DUPLICATE_MCP","Duplicate MCP name.");
  const config=await resourceConfig(root,provider,mcp);
  await environment(root);
  await ensureRoot(root);const lease=await lock(root,"workspace-init",300000);
  try{
    await checkName(root,root,name);
    const {warnings}=await updateRuntime(root);
    const ws=path.join(root,name);
    await fs.mkdir(ws,{mode:0o700});
    try{
      for(const dir of [".codex",".agents/skills","project/.codex","project/.agents/skills"])await mkdir(root,path.join(ws,dir));
      await writeConfig(root,path.join(ws,".codex","config.toml"),config);
      await writeJSON(root,path.join(ws,"env.json"),{});
      await writeJSON(root,path.join(ws,"workspace.json"),{name,desc:desc.trim(),createdAt:new Date().toISOString(),provider,mcp});
      return await info(root,name,warnings);
    }catch(e){ // Incomplete directory is retained; never delete potentially user-edited content.
      throw e;
    }
  }finally{await lease.release();}
}
export async function list(root:string){
  const result=[];
  for(const name of await entries(root,root)){
    if(reserved.has(name.toLowerCase())||!await managed(root,path.join(root,name),true))continue;
    const file=path.join(root,name,"workspace.json");
    if(!(await fs.lstat(path.join(root,name))).isDirectory())continue;
    if(!await managed(root,file,true))continue;
    const d=await metadata(root,name);result.push({name:d.name,desc:d.desc,createdAt:d.createdAt});
  }
  return result.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.name.localeCompare(b.name));
}
