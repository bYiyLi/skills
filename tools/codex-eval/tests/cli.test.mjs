import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawn} from "node:child_process";
import {zstdCompressSync} from "node:zlib";
const pkg=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli=path.join(pkg,"dist","cli.js");
async function setup(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"codex-eval-test-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const mockDir=path.join(home,"mock");await fs.mkdir(mockDir);
  for(const f of ["npm-cli.js","codex.js"])await fs.copyFile(path.join(pkg,"tests","fixtures",f),path.join(mockDir,f));
  const conf=async(c={latest:"1.2.3"})=>fs.writeFile(path.join(mockDir,"mock.json"),JSON.stringify(c));
  await conf();
  const root=path.join(home,".codex-eval");
  const env={...process.env,HOME:home,USERPROFILE:home,npm_execpath:path.join(mockDir,"npm-cli.js"),HOST_SECRET:"must-not-inherit"};
  const run=(...args)=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args],{env,cwd:pkg,stdio:["ignore","pipe","pipe"]});
    let out="",err="";child.stdout.on("data",b=>out+=b);child.stderr.on("data",b=>err+=b);
    child.once("error",reject);child.once("close",code=>resolve({code,out,err,json:()=>JSON.parse(out)}));
  });
  const init=(name,...args)=>run("init",name,"--desc","实验 "+name,...args);
  const write=async(rel,value)=>{const p=path.join(root,rel);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,typeof value==="string"?value:JSON.stringify(value));};
  const read=async(rel)=>JSON.parse(await fs.readFile(path.join(root,rel),"utf8"));
  return {home,root,run,init,write,read,conf};
}
test("initialization, live info/list, raw argv, env inheritance and session absence",async t=>{
  const x=await setup(t);
  const first=await x.init("alpha");assert.equal(first.code,0,first.out+first.err);assert.equal(first.json().codex.version,"1.2.3");
  await x.write("env.json",{GLOBAL_ONLY:"global",OVERRIDE:"global",REMOVED:"global-secret"});
  await x.write("alpha/env.json",{OVERRIDE:"local",REMOVED:null});
  const info=(await x.run("info","alpha")).json();
  assert.equal(info.env.variables.REMOVED.configured,false);assert.equal(info.env.variables.OVERRIDE.source,"local");assert.ok(!JSON.stringify(info).includes("global-secret"));
  assert.deepEqual((await x.run("list")).json().map(v=>v.name),["alpha"]);
  const args=["exec","--json","--model","test","带有空格","--","-c","literal","exit7","stderr"];
  const run=await x.run("codex","alpha",...args);assert.equal(run.code,7);assert.equal(run.err,"native-stderr\n");
  const out=run.json();assert.deepEqual(out.args,args);assert.equal(out.global,"global");assert.equal(out.override,"local");assert.equal(out.removed,null);assert.equal(out.hostSecret,null);
  assert.equal(await fs.realpath(out.cwd),await fs.realpath(path.join(x.root,"alpha","project")));
  assert.deepEqual((await x.run("sessions","alpha")).json(),[]);
});
test("npm failed update keeps old verified version; failed first install creates no workspace",async t=>{
  const x=await setup(t);
  await x.conf({latest:"1.2.3",installFail:true});assert.notEqual((await x.init("bad")).code,0);assert.deepEqual((await x.run("list")).json(),[]);
  await x.conf();assert.equal((await x.init("old")).code,0);
  await x.conf({latest:"1.2.4",installFail:true});const fallback=await x.init("fallback");
  assert.equal(fallback.code,0);assert.equal(fallback.json().codex.version,"1.2.3");assert.equal(fallback.json().warnings[0].code,"CODEX_UPDATE_FAILED");
  await x.conf({latest:"1.2.4"});const next=await x.init("new");assert.equal(next.json().codex.version,"1.2.4");
  assert.ok((await fs.stat(path.join(x.root,"bin/versions/1.2.3/node_modules/@openai/codex/bin/codex.js"))).isFile());
  assert.equal((await x.run("codex","old","exec")).json().version,"1.2.4");
});
test("concurrent and case-insensitive initialization; path escapes; invalid env",async t=>{
  const x=await setup(t);
  const a=await Promise.all([x.init("Same"),x.init("same")]);assert.deepEqual(a.map(v=>v.code).sort(),[0,1]);
  for(const name of ["../escape","bin","CON","bad/name"])assert.notEqual((await x.init(name)).code,0);
  const name=(await x.run("list")).json()[0].name;
  assert.notEqual((await x.run("codex",name,"--cd","/")).code,0);
  assert.notEqual((await x.run("codex",name,"mcp","logout","example")).code,0);
  assert.notEqual((await x.run("codex",name,"exec","--ignore-user-config","test")).code,0);
  assert.notEqual((await x.run("codex",name,"-c","cli_auth_credentials_store=keyring","exec")).code,0);
  await x.write(name+"/env.json",{HOME:"not-allowed"});assert.equal((await x.run("info",name)).json().error.code,"INVALID_ENV");
  await x.write(name+"/env.json",{Foo:"a",FOO:"b"});assert.equal((await x.run("info",name)).json().error.code,"INVALID_ENV");
});
test("Provider and MCP file rotation, exact shared identity, unrelated records retained",async t=>{
  const x=await setup(t);
  await x.write("providers/p/config.toml",'model_provider = "openai"\n');
  await x.write("providers/p/auth.json",{tokens:{access_token:"test-only"}});
  await x.write("mcp/config.toml",'[mcp_servers.example]\nurl="https://example.invalid/mcp"\n');
  const entry={server_name:"example",server_url:"https://example.invalid/mcp",client_id:"client",access_token:"before",scopes:[]};
  const other={...entry,server_url:"https://different.invalid/mcp",access_token:"unrelated"};
  await x.write("mcp/.credentials.json",{selected:entry,unrelated:other});
  assert.equal((await x.init("one","--provider","p","--mcp","example")).code,0);
  assert.equal((await x.run("codex","one","exec","rotate")).code,0);
  assert.equal((await x.read("providers/p/auth.json")).rotated,true);
  const m=await x.read("mcp/.credentials.json");assert.equal(m.selected.access_token,"rotated");assert.deepEqual(m.unrelated,other);
  await assert.rejects(fs.stat(path.join(x.root,"one/.codex/auth.json")),{code:"ENOENT"});
  await assert.rejects(fs.stat(path.join(x.root,"one/.codex/.credentials.json")),{code:"ENOENT"});
  const listed=await x.run("mcp","list","--json");assert.equal(listed.code,0);assert.ok(!listed.out.includes("SECRET"));assert.ok(!listed.out.includes("secret-url"));
  const get=await x.run("mcp","get","example","--json");assert.equal(get.code,0);assert.ok(!get.out.includes("secret-url"));
  const logout=await x.run("mcp","logout","example");assert.equal(logout.code,0);assert.deepEqual(await x.read("mcp/.credentials.json"),{unrelated:other});
});
test("credential conflict preserves files and reports nonzero; no silent overwrite",async t=>{
  const x=await setup(t);
  await x.write("providers/p/config.toml",'model_provider = "openai"\n');
  await x.write("providers/p/auth.json",{tokens:{access_token:"original"}});
  assert.equal((await x.init("one","--provider","p")).code,0);
  await x.write("env.json",{OPENAI_API_KEY:"conflict"});
  assert.notEqual((await x.run("codex","one","exec")).code,0);
  await x.write("env.json",{});
  const failure=await x.run("codex","one","exec","bad-auth");
  assert.notEqual(failure.code,0);assert.match(failure.err,/credential recovery required/);
  assert.equal((await x.read("providers/p/auth.json")).tokens.access_token,"original");
  assert.equal(await fs.readFile(path.join(x.root,"one/.codex/auth.json"),"utf8"),"invalid");
  assert.notEqual((await x.run("codex","one","exec")).code,0);
});
test("native JSONL and zstd session scan preserves fields and fails on malformed data",async t=>{
  const x=await setup(t);assert.equal((await x.init("one")).code,0);
  const records=[{type:"session_meta",timestamp:"2026-01-01T00:00:00Z",payload:{id:"native-1",timestamp:"2026-01-01T00:00:00Z",cli_version:"1.2.3"}},{type:"turn_context",timestamp:"2026-01-01T00:01:00Z",payload:{model:"mock-model"}}];
  const body=records.map(v=>JSON.stringify(v)).join("\n")+"\n";
  await x.write("one/.codex/sessions/2026/01/01/rollout-a.jsonl",body);
  const archive=path.join(x.root,"one/.codex/archived_sessions");await fs.mkdir(archive,{recursive:true});
  const zipped=zstdCompressSync(Buffer.from(body.replace("native-1","native-2").replaceAll("2026-01-01","2026-02-01")));
  await fs.writeFile(path.join(archive,"rollout-b.jsonl.zst"),zipped);
  const result=await x.run("sessions","one");assert.equal(result.code,0,result.out+result.err);const items=result.json();
  assert.deepEqual(items.map(v=>v.id),["native-2","native-1"]);assert.equal(items[0].archived,true);assert.equal(items[0].sizeBytes,zipped.length);assert.equal(items[1].model,"mock-model");assert.equal(items[1].title,null);assert.equal(items[1].codexVersion,"1.2.3");
  await x.write("one/.codex/sessions/broken.jsonl","bad\n");assert.notEqual((await x.run("sessions","one")).code,0);
});

test("recover prepared credential copies only when persisted hashes match",async t=>{
  const x=await setup(t);
  await x.write("providers/p/config.toml",'model_provider = "openai"\n');
  await x.write("providers/p/auth.json",{tokens:{access_token:"synthetic"}});
  assert.equal((await x.init("one","--provider","p")).code,0);
  const bytes=await fs.readFile(path.join(x.root,"providers/p/auth.json"));
  const {createHash}=await import("node:crypto");
  const hash=createHash("sha256").update(bytes).digest("hex");
  const child=spawn(process.execPath,["-e",""],{stdio:"ignore"});const pid=child.pid;
  await new Promise((r,j)=>{child.once("close",r);child.once("error",j);});
  const journal={pid,workspace:"one",provider:"p",mcp:[],phase:"prepared",authBefore:hash,startedAt:new Date().toISOString()};
  await x.write("one/.codex/auth.json",bytes.toString());
  await x.write("bin/locks/workspace-one/owner.json",{...journal,token:"a"});
  await x.write("bin/locks/provider-p/owner.json",{...journal,token:"b"});
  const r=await x.run("codex","one","exec","rotate");assert.equal(r.code,0,r.err);assert.match(r.err,/recovered a verified interrupted/);
  assert.equal((await x.read("providers/p/auth.json")).rotated,true);
  await assert.rejects(fs.stat(path.join(x.root,"one/.codex/auth.json")),{code:"ENOENT"});
  const uncertain={...journal,phase:"running"};
  await x.write("one/.codex/auth.json",bytes.toString());
  await x.write("bin/locks/workspace-one/owner.json",{...uncertain,token:"c"});
  await x.write("bin/locks/provider-p/owner.json",{...uncertain,token:"d"});
  const failed=await x.run("codex","one","exec");assert.notEqual(failed.code,0);assert.match(failed.err,/RECOVERY_REQUIRED/);
  assert.equal(await fs.readFile(path.join(x.root,"one/.codex/auth.json"),"utf8"),bytes.toString());
});
test("running experiment retains its resolved runtime while a new init updates",async t=>{
  const x=await setup(t);assert.equal((await x.init("old")).code,0);
  const active=x.run("codex","old","exec","wait");
  const record=path.join(x.root,"old","runs.jsonl");
  for(let i=0;i<100;i++){
    try{if((await fs.readFile(record,"utf8")).includes('"event":"start"'))break;}catch{}
    await new Promise(r=>setTimeout(r,15));
  }
  await x.conf({latest:"1.2.4"});
  const update=await x.init("new");assert.equal(update.code,0);assert.equal(update.json().codex.version,"1.2.4");
  const result=await active;assert.equal(result.code,0,result.err);assert.equal(result.json().version,"1.2.3");
  assert.equal((await x.run("codex","old","exec")).json().version,"1.2.4");
});
