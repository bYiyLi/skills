import path from "node:path";
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { metadata } from "../core/workspace.js";
import { readConfig, mcpServers, identity, type Config } from "../core/config.js";
import { providerConfig } from "../core/provider.js";
import { environment } from "../core/environment.js";
import { managed, readJSON, canonical } from "../lib/files.js";
import { validateName } from "../lib/paths.js";
import { fail } from "../lib/errors.js";

type State = "ready" | "missing" | "error";
type Scope = "global" | "project";
const paths = {
  global: { config: ".codex/config.toml", agents: ".codex/AGENTS.md", skills: ".agents/skills" },
  project: { config: "project/.codex/config.toml", agents: "project/AGENTS.md", skills: "project/.agents/skills" },
};
async function fileState(root: string, file: string): Promise<State> {
  try {
    if (!await managed(root, file, true)) return "missing";
    const st = await fs.lstat(file);
    return st.isFile() && st.nlink === 1 ? "ready" : "error";
  } catch { return "error"; }
}
async function configAt(root: string, file: string): Promise<{state: State; config: Config | null}> {
  const state = await fileState(root, file);
  if (state !== "ready") return {state, config: null};
  try { return {state, config: await readConfig(root, file, true)}; }
  catch { return {state: "error", config: null}; }
}
function identifier(v: unknown) {
  return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v) ? v : null;
}
function choice(v: unknown, allowed: string[]) {
  return typeof v === "string" && allowed.includes(v) ? v : null;
}
function summary(config: Config | null) {
  return {
    model: identifier(config?.model), modelProvider: identifier(config?.model_provider),
    reasoning: choice(config?.model_reasoning_effort, ["none","minimal","low","medium","high","xhigh"]),
    approval: choice(config?.approval_policy, ["untrusted","on-failure","on-request","never"]),
    sandbox: choice(config?.sandbox_mode, ["read-only","workspace-write","danger-full-access"]),
  };
}
async function skills(root: string, dir: string) {
  let state: State = "ready";
  const items: {name: string; state: State}[] = [];
  try {
    if (!await managed(root, dir, true)) return {state: "missing" as State, items};
    if (!(await fs.lstat(dir)).isDirectory()) return {state: "error" as State, items};
    for (const e of await fs.readdir(dir, {withFileTypes: true})) {
      if (e.name.startsWith(".") || !(e.isDirectory() || e.isSymbolicLink())) continue;
      try { validateName(e.name); } catch { state = "error"; continue; }
      items.push({name:e.name,state:await fileState(root,path.join(dir,e.name,"SKILL.md"))});
    }
  } catch { state = "error"; }
  return {state,items:items.sort((a,b)=>a.name.localeCompare(b.name))};
}
async function runtimeRecord(root: string) {
  // Do not execute a binary to verify a version from this read-only viewer.
  try {
    const v = await readJSON(root,path.join(root,"bin/current.json"));
    if (v === undefined) return {state:"missing" as State,version:null};
    if (v && typeof v === "object" && "version" in v && typeof v.version === "string" &&
        /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v.version)) return {state:"ready" as State,version:v.version};
  } catch {}
  return {state:"error" as State,version:null};
}
export async function workspaceView(root: string, name: string) {
  const data = await metadata(root,name), ws = path.join(root,name);
  const global = await configAt(root,path.join(ws,paths.global.config));
  const project = await configAt(root,path.join(ws,paths.project.config));
  let shared: Record<string,Config> | null = null;
  try { shared=mcpServers(await readConfig(root,path.join(root,"mcp/config.toml"),true)); } catch {}
  let providerState = data.provider ? "unknown" : "unselected";
  try {
    if (data.provider && global.config) providerState = identity(global.config) === identity((await providerConfig(root,data.provider)).config) ? "consistent" : "changed";
  } catch {}
  async function scopeView(scope: Scope, cfg: typeof global) {
    return {config:{state:cfg.state,...summary(cfg.config)},agents:await fileState(root,path.join(ws,paths[scope].agents)),
      skills:await skills(root,path.join(ws,paths[scope].skills))};
  }
  function mcpScope(scope: Scope, cfg: typeof global) {
    let state=cfg.state;
    const items:{name:string;scope:Scope;source:string;status:string;transport:string;enabled:boolean|null}[]=[];
    if(cfg.config)try{
      const actual=mcpServers(cfg.config);
      for(const [n,c] of Object.entries(actual)){
        validateName(n);
        const selected=scope==="global"&&data.mcp.includes(n);
        const http=typeof c.url==="string"&&c.url.length>0, stdio=typeof c.command==="string"&&c.command.length>0;
        items.push({name:n,scope,source:selected?"shared":"local",status:!selected?"local":shared===null?"unknown":Object.hasOwn(shared,n)&&canonical(c)===canonical(shared[n])?"consistent":"changed",
          transport:http===stdio?"unknown":http?"http":"stdio",enabled:typeof c.enabled==="boolean"?c.enabled:null});
      }
      if(scope==="global")for(const n of data.mcp)if(!Object.hasOwn(actual,n))
        items.push({name:n,scope,source:"shared",status:"missing",transport:"unknown",enabled:null});
    }catch{state="error";items.length=0;}
    return {state,items:items.sort((a,b)=>a.name.localeCompare(b.name))};
  }
  let env:{state:State;items:{name:string;source:string;state:string}[]}={state:"error",items:[]};
  try{
    const e=await environment(root,ws);
    env={state:"ready",items:Object.entries(e.variables).map(([name,v])=>({name,
      source:v.source==="global"?"global":!v.configured?"removed":Object.hasOwn(e.globalValues,name)?"override":"local",
      state:!v.configured?"removed":e.values[name].length===0?"empty":!e.values[name].trim()?"blank":"configured"})).sort((a,b)=>a.name.localeCompare(b.name))};
  }catch{}
  return {name:data.name,desc:data.desc,createdAt:data.createdAt,provider:data.provider,providerState,
    runtime:await runtimeRecord(root),global:await scopeView("global",global),project:await scopeView("project",project),
    mcp:{global:mcpScope("global",global),project:mcpScope("project",project)},env};
}
export async function workspaceInstruction(root:string,name:string,scopeValue:string,skill?:string) {
  await metadata(root,name);
  if(scopeValue!=="global"&&scopeValue!=="project")fail("INVALID_SCOPE","Invalid configuration scope.");
  const scope=scopeValue;
  if(skill!==undefined)validateName(skill);
  const relative=skill===undefined?paths[scope].agents:paths[scope].skills+"/"+skill+"/SKILL.md";
  const file=path.join(root,name,relative), state=await fileState(root,file);
  if(state==="missing")fail("INSTRUCTION_NOT_FOUND","Instruction file not found.");
  if(state!=="ready")fail("UNSAFE_PATH","Instruction unavailable.");
  const limit=256*1024;
  const h=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const st=await h.stat();
    if(!st.isFile()||st.nlink!==1||!await managed(root,file,true))fail("UNSAFE_PATH","Unsafe instruction.");
    const check=await fs.lstat(file);
    if(check.dev!==st.dev||check.ino!==st.ino||check.isSymbolicLink())fail("UNSAFE_PATH","Instruction changed during read.");
    if(st.size>limit)fail("INSTRUCTION_TOO_LARGE","Instruction exceeds preview limit.");
    const buf=Buffer.alloc(limit+1);let size=0;
    while(size<=limit){const {bytesRead}=await h.read(buf,size,buf.length-size,size);if(!bytesRead)break;size+=bytesRead;}
    if(size>limit)fail("INSTRUCTION_TOO_LARGE","Instruction exceeds preview limit.");
    let text:string;
    try{text=new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,size));}catch{fail("INSTRUCTION_NOT_TEXT","Instruction is not UTF-8 text.");}
    if(text.includes("\0"))fail("INSTRUCTION_NOT_TEXT","Instruction is not text.");
    return {relative,text};
  }finally{await h.close();}
}
