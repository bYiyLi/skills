import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir,writeFile,mkdtemp } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const home=await mkdtemp(path.join(os.tmpdir(),"codex-eval-acceptance-"));
const root=path.join(home,".codex-eval");
const cli=path.resolve("dist/cli.js");
const requests=[];let seq=0;
const server=createServer(async(req,res)=>{
 let raw="";for await(const chunk of req)raw+=chunk;
 if(req.method==="GET"&&req.url?.includes("/models")){res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({data:[],models:[]}));return;}
 if(req.method!=="POST"||!req.url?.includes("/responses")){res.writeHead(404);res.end();return;}
 requests.push({raw,auth:req.headers.authorization});
 const id=++seq;
 const item={id:"msg_test_"+id,type:"message",status:"completed",role:"assistant",content:[{type:"output_text",text:"mock-ok",annotations:[]}]};
 const response={id:"resp_test_"+id,object:"response",created_at:Math.floor(Date.now()/1000),status:"completed",model:"gpt-5.4",output:[item],usage:{input_tokens:10,output_tokens:2,total_tokens:12,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
 res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
 for(const event of [{type:"response.created",response:{...response,status:"in_progress",output:[]}},{type:"response.output_item.added",output_index:0,item:{...item,status:"in_progress",content:[]}},{type:"response.output_text.delta",item_id:item.id,output_index:0,content_index:0,delta:"mock-ok"},{type:"response.output_item.done",output_index:0,item},{type:"response.completed",response}])res.write("data: "+JSON.stringify(event)+"\n\n");
 res.end("data: [DONE]\n\n");
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));const port=server.address().port;
const call=(args,input)=>new Promise(resolve=>{
 const p=spawn(process.execPath,[cli,...args],{env:{...process.env,HOME:home,USERPROFILE:home},stdio:["pipe","pipe","pipe"]});
 let out="",err="";p.stdout.on("data",c=>out+=c);p.stderr.on("data",c=>err+=c);
 const timer=setTimeout(()=>p.kill("SIGTERM"),45000);p.on("close",(code,signal)=>{clearTimeout(timer);resolve({code,signal,out,err});});p.stdin.end(input);
});
const results={};
try{
 const first=await call(["init","experiment-a","--desc","real isolated A"]);results.initA={code:first.code,err:first.err.slice(-1500)};if(first.code!==0)throw Error("init A failed");
 const init=await call(["init","experiment-b","--desc","real isolated B"]);results.initB={code:init.code,err:init.err.slice(-1500)};
 if(init.code!==0)throw Error("init B failed");
 for(const side of ["a","b"]){
  const w=path.join(root,"experiment-"+side);const ch=path.join(w,".codex");const project=path.join(w,"project");
  await writeFile(path.join(ch,"config.toml"),'model_provider = "mock"\nmodel = "gpt-5.4"\ncli_auth_credentials_store = "file"\nmcp_oauth_credentials_store = "file"\nweb_search = "disabled"\napproval_policy = "never"\nsandbox_mode = "read-only"\n[model_providers.mock]\nname = "Mock"\nbase_url = "http://127.0.0.1:'+port+'/v1"\nenv_key = "MOCK_API_KEY"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n');
  await writeFile(path.join(w,"env.json"),JSON.stringify({MOCK_API_KEY:"synthetic-"+side}));
  await writeFile(path.join(ch,"AGENTS.md"),"This is a synthetic test fixture. Global marker: EVAL_GLOBAL_"+side.toUpperCase()+".\n");
  await mkdir(project,{recursive:true});await writeFile(path.join(project,"AGENTS.md"),"This is a synthetic test fixture. Project marker: EVAL_PROJECT_"+side.toUpperCase()+".\n");
  const skill=path.join(w,".agents","skills","eval-"+side+"-marker");await mkdir(skill,{recursive:true});
  await writeFile(path.join(skill,"SKILL.md"),"---\nname: eval-"+side+"-marker\ndescription: Synthetic test marker EVAL_SKILL_"+side.toUpperCase()+".\n---\nSynthetic test fixture.\n");
  const before=requests.length;
  const run=await call(["codex","experiment-"+side,"exec","--json","--skip-git-repo-check","--model","gpt-5.4","Return a short greeting."]);
  let events=[];try{events=run.out.trim().split("\n").filter(Boolean).map(x=>JSON.parse(x));}catch{}
  const id=events.find(e=>e.type==="thread.started")?.thread_id;
  const body=requests.slice(before).map(x=>x.raw).join("\n");const other=side==="a"?"B":"A";
  results[side]={code:run.code,err:run.err.slice(-2000),eventTypes:events.map(e=>e.type),threadId:id,requestCount:requests.length-before,auth:requests.slice(before).some(x=>x.auth==="Bearer synthetic-"+side),ownGlobal:body.includes("EVAL_GLOBAL_"+side.toUpperCase()),ownProject:body.includes("EVAL_PROJECT_"+side.toUpperCase()),ownSkill:body.includes("EVAL_SKILL_"+side.toUpperCase()),foreignMarkers:["GLOBAL","PROJECT","SKILL"].some(x=>body.includes("EVAL_"+x+"_"+other))};
  if(!events.length)results[side].out=run.out.slice(-1200);
 }
 if(results.a.threadId&&results.a.code===0){
 const resumed=await call(["codex","experiment-a","exec","resume",results.a.threadId,"--json","--skip-git-repo-check","Return another greeting."]);
 let e=[];try{e=resumed.out.trim().split("\n").filter(Boolean).map(x=>JSON.parse(x));}catch{}
 results.resume={code:resumed.code,id:e.find(x=>x.type==="thread.started")?.thread_id,types:e.map(x=>x.type),err:resumed.err.slice(-1500)};
 const archived=await call(["codex","experiment-a","archive",results.a.threadId]);results.archive={code:archived.code,out:archived.out.slice(-1000),err:archived.err.slice(-1000)};
 }
 for(const side of ["a","b"]){const r=await call(["sessions","experiment-"+side]);results["sessions_"+side]={code:r.code,out:r.out.slice(0,3000),err:r.err.slice(-1000)};}
}catch(e){results.error=String(e);}
finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
console.log(JSON.stringify({home,...results},null,2));
assert.equal(results.error,undefined);
for(const side of ["a","b"]){const r=results[side];assert.equal(r.code,0);assert.ok(r.auth&&r.ownGlobal&&r.ownProject&&r.ownSkill&&!r.foreignMarkers);assert.ok(r.eventTypes.includes("turn.completed"));}
assert.equal(results.resume.code,0);assert.equal(results.resume.id,results.a.threadId);assert.equal(results.archive.code,0);
for(const side of ["a","b"]){const r=results["sessions_"+side];assert.equal(r.code,0);const list=JSON.parse(r.out);assert.equal(list.length,1);assert.equal(list[0].id,results[side].threadId);assert.equal(list[0].archived,side==="a");assert.ok(path.isAbsolute(list[0].path)&&list[0].sizeBytes>0);}
