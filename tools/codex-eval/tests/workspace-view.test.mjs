import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWebApp } from "../dist/server/index.js";

const host="127.0.0.1:3210";
const request=(app,route,options={})=>app.request("http://"+host+route,{...options,headers:{host,...options.headers}});
async function setup(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"codex-eval-workspace-view-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const put=async(rel,value)=>{const file=path.join(root,rel);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,typeof value==="string"?value:JSON.stringify(value));};
  await mkdir(path.join(root,"sample/project"),{recursive:true});
  await put("sample/workspace.json",{name:"sample",desc:"Synthetic workspace",createdAt:"2026-12-06T00:00:00Z",provider:"demo",mcp:["shared","absent"]});
  await put("providers/demo/config.toml",'model_provider = "openai"\n');
  await put("mcp/config.toml",'[mcp_servers.shared]\nurl = "https://example.invalid/mcp"\n[mcp_servers.absent]\ncommand = "node"\n');
  await put("sample/.codex/config.toml",'model_provider = "openai"\nmodel = "gpt-demo"\nmodel_reasoning_effort = "high"\n[mcp_servers.shared]\nurl = "https://example.invalid/mcp"\n[mcp_servers.local]\ncommand = "node"\nargs = ["SYNTHETIC_SECRET_ARGUMENT"]\n');
  await put("sample/.codex/AGENTS.md","# Sample instructions\nRead evidence first.\n");
  await put("sample/.agents/skills/demo-one/SKILL.md","# Skill One\n");
  await put("sample/.agents/skills/demo-two/SKILL.md","# Skill Two\n");
  await put("sample/project/AGENTS.md","# Project only\n");
  await put("sample/project/.codex/config.toml",'model = "project-demo"\n[mcp_servers.project-local]\ncommand = "npx"\n');
  await put("env.json",{GLOBAL_ONLY:"SYNTHETIC_GLOBAL_SECRET",OVERRIDE:"SYNTHETIC_GLOBAL",REMOVE:"SYNTHETIC_REMOVE"});
  await put("sample/env.json",{OVERRIDE:"SYNTHETIC_LOCAL_SECRET",REMOVE:null,LOCAL:"",BLANK:"  "});
  return {root,put,app:createWebApp(()=>3210,root)};
}
test("workspace view projects current scoped configuration and merged variables without raw secrets",async t=>{
  const {app,root,put}=await setup(t);
  const response=await request(app,"/api/workspaces/sample");assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const raw=await response.text();assert.doesNotMatch(raw,/SYNTHETIC_|Read evidence first|Skill One|https:\/\/example/);
  const d=JSON.parse(raw);
  assert.equal(d.providerState,"consistent");
  assert.equal(d.global.config.model,"gpt-demo");
  assert.equal(d.project.config.model,"project-demo");
  assert.deepEqual(d.global.skills.items.map(s=>s.name),["demo-one","demo-two"]);
  assert.equal(d.global.agents,"ready");
  assert.equal(d.runtime.state,"missing");
  const mcp=Object.fromEntries(d.mcp.global.items.map(m=>[m.name,m.status]));
  assert.deepEqual(mcp,{absent:"missing",local:"local",shared:"consistent"});
  assert.equal(d.mcp.project.items[0].name,"project-local");
  assert.deepEqual(Object.fromEntries(d.env.items.map(e=>[e.name,[e.source,e.state]])),{
    BLANK:["local","blank"],GLOBAL_ONLY:["global","configured"],LOCAL:["local","empty"],OVERRIDE:["override","configured"],REMOVE:["removed","removed"]
  });
  const before=await readFile(path.join(root,"sample/.codex/config.toml"));
  await request(app,"/api/workspaces/sample");assert.deepEqual(await readFile(path.join(root,"sample/.codex/config.toml")),before);
  await put("sample/project/.codex/config.toml","[broken");
  await put("sample/env.json","{");
  const partial=await (await request(app,"/api/workspaces/sample")).json();
  assert.equal(partial.project.config.state,"error");assert.equal(partial.env.state,"error");assert.equal(partial.global.config.state,"ready");
  assert.equal((await request(app,"/api/workspaces/absent")).status,404);
  assert.equal((await request(app,"/api/workspaces/%2e%2e%2fproviders")).status,400);
  assert.equal((await request(app,"/api/workspaces/sample",{method:"POST"})).status,405);
  assert.equal((await request(app,"/api/workspaces/sample",{headers:{origin:"https://evil.invalid"}})).status,403);
});
test("instruction endpoint is scoped, bounded, on demand and rejects path escapes and links",async t=>{
  const {app,root,put}=await setup(t);
  const prefix="/api/workspaces/sample/instructions/";
  const agents=await request(app,prefix+"global/agents");assert.equal(agents.status,200);
  assert.deepEqual(await agents.json(),{relative:".codex/AGENTS.md",text:"# Sample instructions\nRead evidence first.\n"});
  for(const [scope,expected] of [["global","# Skill One\n"],["project","# Project only\n"]]){
    const r=await request(app,prefix+scope+(scope==="global"?"/skills/demo-one":"/agents"));assert.equal(r.status,200);assert.equal((await r.json()).text,expected);
  }
  assert.equal((await request(app,prefix+"global/skills/absent")).status,404);
  assert.equal((await request(app,prefix+"other/agents")).status,400);
  assert.equal((await request(app,prefix+"global/skills/%2e%2e%2f..")).status,400);
  assert.equal((await request(app,prefix+"global/auth.json")).status,404);
  await put("sample/.agents/skills/large/SKILL.md","x".repeat(256*1024+1));
  assert.equal((await request(app,prefix+"global/skills/large")).status,413);
  await put("sample/.agents/skills/binary/SKILL.md","a\0b");
  assert.equal((await request(app,prefix+"global/skills/binary")).status,500);
  if(process.platform!=="win32"){
    await put("outside.txt","SYNTHETIC_OUTSIDE");
    await mkdir(path.join(root,"sample/.agents/skills/link"),{recursive:true});
    await symlink(path.join(root,"outside.txt"),path.join(root,"sample/.agents/skills/link/SKILL.md"));
    const blocked=await request(app,prefix+"global/skills/link");assert.equal(blocked.status,500);assert.doesNotMatch(await blocked.text(),/SYNTHETIC_OUTSIDE/);
  }
});
