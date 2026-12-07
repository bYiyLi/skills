import path from "node:path";
import * as fs from "node:fs/promises";
import { fail } from "../lib/errors.js";
import { atomic,canonical,digest,managed,readBytes,removeFile,writeJSON } from "../lib/files.js";
import { inside } from "../lib/paths.js";
import { lock,type Lock } from "../lib/lock.js";
import { inherit,isolatedEnv } from "../lib/process.js";
import { metadata } from "./workspace.js";
import { currentRuntime } from "./runtime.js";
import { environment } from "./environment.js";
import { assertFileStores,mcpServers,readConfig } from "./config.js";
import { assertProviderIdentity,providerConfig,validateAuth } from "./provider.js";
import { credentials,selectCredentials,mergeCredentials,sharedMcpSelection } from "./mcp.js";
import { recoverKnown } from "./recovery.js";
const boundaryKey=/^(?:cli_auth_credentials_store|mcp_oauth_credentials_store|auth_keyring_backend|codex_home|home|cwd|sqlite_home|log_dir|profile|profiles|mcp_servers|mcp_oauth|model_provider|model_providers|forced_login_method|forced_chatgpt_workspace_id|chatgpt_base_url|project_root_markers)(?:[.\[]|$)/;
export async function validateArgv(root:string,ws:string,args:string[],sharedProvider:boolean){
  const positionals:string[]=[];
  const optionValues=new Set(["--model","-m","--sandbox","-s","--ask-for-approval","-a","--enable","--disable","--color","--thread-source","--cyber-access-program"]);
  for(let i=0;i<args.length;i++){
    const token=args[i];if(token==="--")break;
    let key=token.split("=")[0];let val=token.includes("=")?token.slice(token.indexOf("=")+1):undefined;
    if(key==="-c"||key==="--config"||key.startsWith("-c")&&!key.startsWith("--")){
      if(key!=="-c"&&key!=="--config")val=token.slice(2);
      const v=val??args[++i];if(!v||!v.includes("="))fail("INVALID_CODEX_ARG","Invalid Codex config override.");
      const configKey=v.slice(0,v.indexOf("=")).trim();
      if(configKey.includes('"')||configKey.includes("'")||boundaryKey.test(configKey))fail("CODEX_BOUNDARY_CONFLICT","Codex override affects a managed configuration boundary.");
      continue;
    }
    if(key==="--cd"||key==="-C"||key==="--add-dir"||key.startsWith("-C")&&!key.startsWith("--")){
      if(key.startsWith("-C")&&key!=="-C")val=token.slice(2);
      const v=val??args[++i];if(!v)fail("INVALID_CODEX_ARG","Missing Codex path argument.");
      const target=path.resolve(ws,"project",v);
      if(!inside(ws,target)||!await managed(root,target,true))fail("CODEX_BOUNDARY_CONFLICT","Codex path argument is outside the managed workspace or does not exist.");
      continue;
    }
    if(["--profile","-p","--remote","--remote-auth-token-env","--ignore-user-config","--cloud","--worktree"].includes(key)||key.startsWith("-p")&&!key.startsWith("--")||sharedProvider&&["--oss","--local-provider"].includes(key))fail("CODEX_BOUNDARY_CONFLICT","Codex argument can change the managed runtime or credential identity.");
    if(["--output-schema","--output-last-message","-o","--image","-i"].includes(key)){
      const v=val??args[++i];if(!v)fail("INVALID_CODEX_ARG","Missing native path argument.");
      const target=path.resolve(ws,"project",v);if(!inside(ws,target))fail("CODEX_BOUNDARY_CONFLICT","Native file argument is outside the workspace.");
      await managed(root,target,true);continue;
    }
    if(optionValues.has(key)){if(val===undefined)i++;continue;}
    if(!token.startsWith("-"))positionals.push(token);
  }
  if(["update","app","remote-control","cloud","app-server","exec-server"].includes(positionals[0]))fail("CODEX_BOUNDARY_CONFLICT","Native command can replace the managed runtime or escape its lifecycle.");
  if(positionals[0]==="mcp"&&positionals[1]==="logout")fail("MCP_LOGOUT_BLOCKED","Use codex-eval mcp logout for managed file-only logout.");
  if(sharedProvider&&["login","logout"].includes(positionals[0]))fail("PROVIDER_AUTH_CONFLICT","Use codex-eval provider login/logout for shared identity.");
}
async function copyMaybe(root:string,file:string,bytes:Buffer|null){
  if(bytes===null)await removeFile(root,file);else await atomic(root,file,bytes);
}
async function appendRun(root:string,ws:string,record:Record<string,unknown>){
  const file=path.join(ws,"runs.jsonl");await managed(root,file,true);
  await fs.appendFile(file,JSON.stringify(record)+"\n",{mode:0o600});
}
export async function execute(root:string,name:string,args:string[]):Promise<number>{
  const data=await metadata(root,name);const ws=path.join(root,name),home=path.join(ws,".codex"),cwd=path.join(ws,"project");
  await validateArgv(root,ws,args,!!data.provider);
  const runtime=await currentRuntime(root);if(!runtime)fail("CODEX_UNAVAILABLE","No verified Codex runtime; run init first.");
  const localEnv=await environment(root,ws);
  const env={...isolatedEnv(ws,home),...localEnv.values};
  await recoverKnown(root,data);
  const leases:Lock[]=[];let dirty=false,closed=false,code=1;
  const authPath=path.join(home,"auth.json"),mcpPath=path.join(home,".credentials.json");
  let phase:Record<string,unknown>={workspace:name,version:runtime.version,phase:"preparing",startedAt:new Date().toISOString()};
  const update=async(p:Record<string,unknown>)=>{phase={...phase,...p};for(const l of leases)await l.update(phase);};
  try{
    leases.push(await lock(root,"workspace-"+name.toLowerCase()));
    await update({phase:"preparing",provider:data.provider,mcp:data.mcp});
    if(data.provider){leases.push(await lock(root,"provider-"+data.provider.toLowerCase()));await update({});}
    if(data.mcp.length){leases.push(await lock(root,"mcp"));await update({});}
    const cfg=await readConfig(root,path.join(home,"config.toml"),true),projectCfg=await readConfig(root,path.join(cwd,".codex","config.toml"));
    assertFileStores(cfg);assertFileStores(projectCfg,false);
    if("mcp_servers" in projectCfg||"profile" in projectCfg||"profiles" in projectCfg||"profile" in cfg||"profiles" in cfg)fail("CODEX_CONFIG_CONFLICT","Project MCP/profile overrides require identity verification.");
    let sharedAuthPath:string|null=null,originalAuth:Buffer|null=null;
    if(data.provider){
      const p=await providerConfig(root,data.provider);
      sharedAuthPath=path.join(p.dir,"auth.json");originalAuth=await readBytes(root,sharedAuthPath);validateAuth(originalAuth);
      assertProviderIdentity(p.config,cfg,projectCfg,localEnv.values,originalAuth!==null);
      if(await readBytes(root,authPath)!==null)fail("RECOVERY_REQUIRED","Workspace already contains credentials; retained without overwriting.");
    }
    const sharedMcpPath=path.join(root,"mcp",".credentials.json");
    const sharedConfig=data.mcp.length?mcpServers(await readConfig(root,path.join(root,"mcp","config.toml"),true)):{};
    const selected=sharedMcpSelection(mcpServers(cfg),sharedConfig,data.mcp,localEnv.globalValues,localEnv.values);
    const mcpOriginal=data.mcp.length?await credentials(root,sharedMcpPath):{};
    const mcpBytes=data.mcp.length?await readBytes(root,sharedMcpPath):null;
    const prepared=selectCredentials(mcpOriginal,selected);
    if(data.mcp.length&&await readBytes(root,mcpPath)!==null)fail("RECOVERY_REQUIRED","Workspace already contains MCP credentials; retained without overwriting.");
    // Journal hashes and paths, never credential contents or argv.
    await update({phase:"prepared",provider:data.provider,mcp:data.mcp,authBefore:digest(originalAuth),mcpBefore:digest(mcpBytes),mcpPrepared:data.mcp.length?digest(Buffer.from(JSON.stringify(prepared,null,2)+"\n")):null,configFingerprint:digest(Buffer.from(canonical({cfg,projectCfg,selected})))});
    dirty=true;
    if(sharedAuthPath)await copyMaybe(root,authPath,originalAuth);
    if(data.mcp.length)await writeJSON(root,mcpPath,prepared);
    await update({phase:"launching"});
    await appendRun(root,ws,{event:"start",version:runtime.version,startedAt:phase.startedAt});
    try{
      code=await inherit(runtime.command,args,cwd,env,async pid=>{await update({phase:"running",childPid:pid});});
      closed=true;
    }catch{
      // Spawn/exit result uncertain: do not assume no child or no refresh.
      await update({phase:"unknown"});
      fail("CODEX_EXECUTION_UNKNOWN","Codex execution state is unknown; credentials retained.");
    }
    await update({phase:"closed",exitCode:code});
    try{
      const nextAuth=sharedAuthPath?await readBytes(root,authPath):null;validateAuth(nextAuth);
      const afterMcp=data.mcp.length?await credentials(root,mcpPath):{};
      const merged=data.mcp.length?mergeCredentials(mcpOriginal,prepared,afterMcp,selected):{};
      if(sharedAuthPath&&digest(await readBytes(root,sharedAuthPath))!==digest(originalAuth))fail("AUTH_CONCURRENT_CHANGE","Shared auth changed while Codex was running.");
      if(data.mcp.length&&digest(await readBytes(root,sharedMcpPath))!==digest(mcpBytes))fail("MCP_CONCURRENT_CHANGE","Shared MCP credentials changed while Codex was running.");
      // Persist intended output hashes before writing shared state; retain local files on any uncertainty.
      await update({phase:"reclaiming",authAfter:digest(nextAuth),mcpAfter:data.mcp.length?digest(Buffer.from(JSON.stringify(merged,null,2)+"\n")):null,mcpLocalAfter:data.mcp.length?digest(await readBytes(root,mcpPath)):null});
      if(sharedAuthPath){
        await copyMaybe(root,sharedAuthPath,nextAuth);
        if(digest(await readBytes(root,sharedAuthPath))!==digest(nextAuth))fail("AUTH_RECLAIM_FAILED","Shared auth verification failed.");
      }
      if(data.mcp.length){
        await writeJSON(root,sharedMcpPath,merged);
        if(canonical(await credentials(root,sharedMcpPath))!==canonical(merged))fail("MCP_RECLAIM_FAILED","Shared MCP verification failed.");
      }
      await update({phase:"reclaimed"});
      if(sharedAuthPath)await removeFile(root,authPath);
      if(data.mcp.length)await removeFile(root,mcpPath);
      await update({phase:"complete"});
      dirty=false;
    }catch(e){
      process.stderr.write("codex-eval: credential recovery required; run records and credential files retained.\n");
      if(code===0)code=1;
    }
    await appendRun(root,ws,{event:"exit",version:runtime.version,startedAt:phase.startedAt,endedAt:new Date().toISOString(),exitCode:code,credentialReclaimed:!dirty});
    return code;
  }finally{
    if(!dirty){for(const l of leases.reverse())await l.release();}
  }
}
