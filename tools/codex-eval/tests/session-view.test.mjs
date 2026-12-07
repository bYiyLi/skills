import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, readFile, rename, symlink, rm } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { serve } from "@hono/node-server";
import { createWebApp } from "../dist/server/index.js";

const id="00000000-0000-4000-8000-000000000001";
const stamp="2026-12-06T08:30:00Z";
const row=(type,payload)=>({timestamp:stamp,type,payload});
const lines=rows=>rows.map(x=>JSON.stringify(x)).join("\n")+"\n";
const msg=(role,text,extra={})=>row("response_item",{type:"message",role,content:[{type:role==="user"?"input_text":"output_text",text}],...extra});
const url="/api/workspaces/demo/sessions/"+id;
function setNativeThread(database,id,historyMode,name,title,firstUserMessage,preview=firstUserMessage){
  database.prepare("UPDATE threads SET history_mode=?,name=?,title=?,first_user_message=?,preview=? WHERE id=?").run(historyMode,name,title,firstUserMessage,preview,id);
}
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"codex-eval-session-view-"));
  const ws=path.join(root,"demo");
  const dir=path.join(ws,".codex/sessions"), archive=path.join(ws,".codex/archived_sessions");
  await mkdir(dir,{recursive:true});await mkdir(archive,{recursive:true});await mkdir(path.join(ws,"project"));
  await writeFile(path.join(ws,"workspace.json"),JSON.stringify({name:"demo",desc:"Synthetic session",createdAt:stamp,provider:null,mcp:[]}));
  const database=new DatabaseSync(path.join(ws,".codex","state_5.sqlite"));
  database.exec("PRAGMA journal_mode=WAL");
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, history_mode TEXT NOT NULL, name TEXT, title TEXT NOT NULL, first_user_message TEXT NOT NULL, preview TEXT NOT NULL)");
  database.prepare("INSERT INTO threads (id,history_mode,name,title,first_user_message,preview) VALUES (?,?,?,?,?,?)").run(id,"paginated","演示会话","首条用户消息","首条用户消息","会话预览");
  t.after(async()=>{database.close();await rm(root,{recursive:true,force:true});});
  const file=path.join(dir,id+".jsonl");
  const records=[
    row("session_meta",{id,timestamp:stamp,cli_version:"0.174.0",base_instructions:"HIDDEN_BASE"}),
    row("turn_context",{model:"gpt-demo",cwd:"HIDDEN_CWD"}),
    msg("developer","HIDDEN_DEVELOPER"),
    msg("user","HIDDEN_HARNESS",{internal_chat_message_metadata_passthrough:{content_item_kinds:["agents_md.instructions"],content_item_metadata:[{provenance:{type:"agents_md"}}]}}),
    msg("user","请核对资料。",{internal_chat_message_metadata_passthrough:{content_item_kinds:["user.text"],content_item_metadata:[{provenance:{type:"user"}}]}}),
    row("event_msg",{type:"task_started"}),
    row("response_item",{type:"reasoning",summary:[{type:"summary_text",text:"记录的摘要"}],content:[{type:"reasoning_text",text:"HIDDEN_RAW"}],encrypted_content:"HIDDEN_ENCRYPTED"}),
    row("response_item",{type:"function_call",name:"read_file",call_id:"call-1",arguments:'{"path":"example.txt"}'}),
    row("response_item",{type:"function_call_output",call_id:"call-1",output:"Synthetic output"}),
    row("event_msg",{type:"item_completed",item:{type:"message",text:"HIDDEN_DUPLICATE"}}),
    msg("assistant","已核对模拟资料。"),
    row("token_usage_record",{usage:{input_tokens:120,output_tokens:45,total_tokens:165}}),
    row("event_msg",{type:"task_complete"}),
  ];
  await writeFile(file,lines(records));
  return {root,ws,dir,archive,file,records,database};
}
const request=(app,route,options={})=>app.request("http://127.0.0.1:3210"+route,{...options,headers:{host:"127.0.0.1:3210",...options.headers}});
test("session projection preserves order, native identity, tool pairs and explicit summary without internal records",async t=>{
  const {root,file,records,archive}=await fixture(t);
  const app=createWebApp(()=>3210,root);
  const before=await readFile(file);
  const res=await request(app,url);assert.equal(res.status,200);
  const raw=await res.text();assert.doesNotMatch(raw,/HIDDEN_|absolute_path|encrypted_content/);
  const d=JSON.parse(raw);
  assert.equal(d.id,id);assert.equal(d.model,"gpt-demo");assert.equal(d.codexVersion,"0.174.0");
  assert.deepEqual(d.entries.map(e=>e.type),["user","event","reasoning","tool","assistant","event"]);
  assert.equal(d.entries[3].label,"read_file");assert.match(d.entries[3].text,/example.txt/);assert.equal(d.entries[3].result,"Synthetic output");
  assert.deepEqual(d.usage,{input:120,output:45,total:165});
  assert.equal(d.records,records.length);assert.equal(d.partialTail,false);assert.equal(d.archived,false);
  assert.deepEqual(await readFile(file),before);
  assert.equal((await request(app,url,{method:"POST"})).status,405);
  assert.equal((await request(app,url,{headers:{origin:"https://evil.invalid"}})).status,403);
  assert.equal((await request(app,"/api/workspaces/demo/sessions/absent")).status,404);
  assert.equal((await request(app,"/api/workspaces/demo/sessions/%2e%2e%2fsecret")).status,400);
  // Archive compression is read from the original native record; no extracted file is written.
  await writeFile(path.join(archive,id+".jsonl.zst"),zstdCompressSync(before));await rm(file);
  const compressed=await (await request(app,url)).json();
  assert.equal(compressed.archived,true);assert.deepEqual(compressed.entries,d.entries);
});
test("Codex paginated threads display native name, then fall back to native preview",async t=>{
  const {root,file,database}=await fixture(t);
  const prompt="下面是一条很长的首条用户 Prompt，不能作为会话名称显示.";
  const name="Codex 原生会话名称";
  setNativeThread(database,id,"paginated",name,prompt,prompt);
  const before=database.prepare("SELECT history_mode,name,title,first_user_message,preview FROM threads WHERE id=?").get(id);
  const app=createWebApp(()=>3210,root);
  const listResponse=await request(app,"/api/workspaces/demo/sessions");assert.equal(listResponse.status,200);
  const list=await listResponse.json();assert.equal(list.length,1);assert.equal(list[0].title,name);
  const detail=await (await request(app,url)).json();assert.equal(detail.title,name);
  await appendFile(file,lines([row("event_msg",{type:"thread_name_updated",thread_name:"不应覆盖原生名称"})]));
  assert.equal((await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title,name);
  setNativeThread(database,id,"paginated",null,prompt,prompt,"Codex 原生 preview");
  const fallback=(await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title;
  assert.equal(fallback,"Codex 原生 preview");
  assert.equal((await (await request(app,url)).json()).title,fallback);
  const after=database.prepare("SELECT history_mode,name,title,first_user_message,preview FROM threads WHERE id=?").get(id);
  assert.equal(after.history_mode,"paginated");assert.equal(after.name,null);assert.equal(after.title,prompt);assert.equal(after.preview,"Codex 原生 preview");
  assert.equal(before.name,name);assert.equal(before.title,prompt);assert.equal(before.first_user_message,prompt);
});
test("Codex legacy threads prefer a distinct title, then indexed name, then preview",async t=>{
  const {root,ws,database}=await fixture(t);
  const prompt="legacy 首条用户消息";
  setNativeThread(database,id,"legacy",null,"Codex legacy 原生标题",prompt,"legacy preview");
  const app=createWebApp(()=>3210,root);
  assert.equal((await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title,"Codex legacy 原生标题");
  assert.equal((await (await request(app,url)).json()).title,"Codex legacy 原生标题");
  setNativeThread(database,id,"legacy",null,prompt,prompt,"legacy preview");
  await writeFile(path.join(ws,".codex","session_index.jsonl"),[
    JSON.stringify({id,thread_name:"过期的 legacy 索引名称",updated_at:"2026-12-06T07:30:00Z"}),
    JSON.stringify({id,thread_name:"Codex legacy 索引名称",updated_at:"2026-12-06T09:30:00Z"})
  ].join("\n")+"\n");
  assert.equal((await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title,"Codex legacy 索引名称");
  await rm(path.join(ws,".codex","session_index.jsonl"));
  assert.equal((await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title,"legacy preview");
});
test("codex exec sessions use the native preview when no generated name exists",async t=>{
  const {root,database}=await fixture(t);
  const prompt="下面是一条给 Agent 执行的 Prompt：很长的初始指令内容.";
  setNativeThread(database,id,"paginated",null,prompt,prompt);
  const app=createWebApp(()=>3210,root);
  const list=await (await request(app,"/api/workspaces/demo/sessions")).json();
  assert.equal(list[0].title,prompt);
  const detail=await (await request(app,url)).json();assert.equal(detail.title,prompt);
});
test("Codex legacy threads display threads.title and fall back to session_index.jsonl",async t=>{
  const {root,ws,database}=await fixture(t);
  const prompt="legacy 首条用户消息";
  setNativeThread(database,id,"legacy","不应覆盖 legacy title","Codex legacy 原生标题",prompt);
  const app=createWebApp(()=>3210,root);
  assert.equal((await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title,"Codex legacy 原生标题");
  assert.equal((await (await request(app,url)).json()).title,"Codex legacy 原生标题");
  setNativeThread(database,id,"legacy","不作为 legacy 回退","",prompt);
  await writeFile(path.join(ws,".codex","session_index.jsonl"),[
    JSON.stringify({id,thread_name:"过期的 legacy 索引名称",updated_at:"2026-12-06T07:30:00Z"}),
    JSON.stringify({id,thread_name:"Codex legacy 索引名称",updated_at:"2026-12-06T09:30:00Z"})
  ].join("\n")+"\n");
  assert.equal((await (await request(app,"/api/workspaces/demo/sessions")).json())[0].title,"Codex legacy 索引名称");
  assert.equal((await (await request(app,url)).json()).title,"Codex legacy 索引名称");
});
test("active incomplete tail is not a corrupt complete record; finished malformed records are errors",async t=>{
  const {root,file}=await fixture(t);const app=createWebApp(()=>3210,root);
  const text=JSON.stringify(msg("assistant","完整追加"));
  await appendFile(file,text.slice(0,30));
  const a=await request(app,url);assert.equal(a.status,200);const partial=await a.json();
  assert.equal(partial.partialTail,true);assert.ok(!partial.entries.some(e=>e.text==="完整追加"));
  const list=await request(app,"/api/workspaces/demo/sessions");assert.equal(list.status,200);
  await appendFile(file,text.slice(30)+"\n");
  const complete=await (await request(app,url)).json();
  assert.equal(complete.partialTail,false);assert.equal(complete.entries.at(-1).text,"完整追加");
  await appendFile(file,"{bad}\n");
  assert.equal((await request(app,url)).status,500);
});
test("session preview rejects unknown and unsafe paths",async t=>{
  const {root,file,dir}=await fixture(t);const app=createWebApp(()=>3210,root);
  if(process.platform!=="win32"){
    await rm(file);const outside=path.join(root,"outside.jsonl");await writeFile(outside,lines([row("session_meta",{id,title:"OUTSIDE_SECRET"})]));
    await symlink(outside,path.join(dir,id+".jsonl"));
    const r=await request(app,url);assert.equal(r.status,500);assert.doesNotMatch(await r.text(),/OUTSIDE_SECRET/);
  }
});
test("real session SSE observes complete appends and archive relocation, with snapshot identity", {timeout:15000},async t=>{
  const {root,file,archive,dir}=await fixture(t);let port=0;
  await writeFile(path.join(dir,"sse-unrelated-corrupt.jsonl"),"bad\n");
  const app=createWebApp(()=>port,root);
  const server=serve({fetch:app.fetch,hostname:"127.0.0.1",port:0});
  const controller=new AbortController();
  t.after(async()=>{controller.abort();await new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.()});});
  if(!server.listening)await once(server,"listening");port=server.address().port;
  const response=await fetch("http://127.0.0.1:"+port+url+"/events",{signal:controller.signal});
  if(response.status!==200)throw Error("SSE status "+response.status+": "+await response.text());assert.match(response.headers.get("content-type"),/^text\/event-stream/);
  const reader=response.body.getReader();let buffer="";
  async function snapshot(){
    while(true){
      let at=buffer.indexOf("\n\n");
      while(at>=0){
        const frame=buffer.slice(0,at);buffer=buffer.slice(at+2);
        if(frame.includes("event: snapshot"))return JSON.parse(frame.split("\n").find(x=>x.startsWith("data: ")).slice(6));
        at=buffer.indexOf("\n\n");
      }
      const {value,done}=await reader.read();if(done)throw Error("Stream ended before snapshot");
      buffer+=Buffer.from(value).toString("utf8");
    }
  }
  const first=await snapshot();assert.equal(first.archived,false);
  const addition=JSON.stringify(msg("assistant","实时追加"));
  await appendFile(file,addition.slice(0,25));
  const partial=await snapshot();assert.equal(partial.partialTail,true);assert.equal(partial.entries.length,first.entries.length);
  await appendFile(file,addition.slice(25)+"\n");
  const updated=await snapshot();assert.equal(updated.entries.at(-1).text,"实时追加");
  await rename(file,path.join(archive,path.basename(file)));
  const archived=await snapshot();assert.equal(archived.archived,true);assert.equal(archived.id,id);
  await reader.cancel();
});


test("complete tool evidence, native context, images and raw pages do not truncate recorded content",async t=>{
  const {root,file,records,archive}=await fixture(t);
  const app=createWebApp(()=>3210,root);
  const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const long="证据明细内容 ".repeat(6000)+"FULL_END_MARKER";
  assert.ok(long.length>32768);
  const args=JSON.stringify({content:long});
  const usage={input_tokens:340,output_tokens:80,total_tokens:420,cached_input_tokens:100,reasoning_output_tokens:12};
  const extra=[
    row("turn_context",{turn_id:"turn-2",model:"gpt-demo-2",effort:"high"}),
    row("response_item",{type:"message",role:"user",content:[{type:"input_text",text:"检查图片"},{type:"input_image",image_url:png},{type:"input_image",image_url:"https://outside.invalid/private.png"},{type:"input_text",text:"图片后的文字"}]}),
    row("response_item",{type:"function_call",name:"exec_command",call_id:"long-call",arguments:args}),
    row("event_msg",{type:"exec_command_begin",call_id:"long-call",started_at_ms:1796545800000,command:["demo"]}),
    row("event_msg",{type:"exec_command_end",call_id:"long-call",completed_at_ms:1796545801234,duration:{secs:1,nanos:234000000},exit_code:7,status:"failed",stdout:"demo stdout",stderr:"demo stderr"}),
    row("response_item",{type:"function_call_output",call_id:"long-call",output:long}),
    row("response_item",{type:"function_call",name:"image_tool",call_id:"image-call",arguments:"{}"}),
    row("response_item",{type:"function_call_output",call_id:"image-call",output:[{type:"image",mimeType:"image/png",data:png.split(",")[1]}]}),
    row("token_usage_record",{turn_id:"turn-2",response_id:"response-2",model:"gpt-demo-2",usage,turn_token_usage:usage,thread_token_usage:{...usage,total_tokens:585}}),
    row("event_msg",{type:"token_count",info:{last_token_usage:usage,total_token_usage:usage}}),
    row("event_msg",{type:"mcp_tool_call_begin",call_id:"native-only",invocation:{server:"demo",tool:"search",arguments:{query:"test"}}}),
    row("event_msg",{type:"mcp_tool_call_end",call_id:"native-only",duration:{secs:0,nanos:200000000},result:{ok:true}}),
    msg("assistant",long),
    ...Array.from({length:25},(_,i)=>row("unknown_native_type",{index:i,marker:"UNPROJECTED_"+i})),
  ];
  await appendFile(file,lines(extra));
  const before=await readFile(file);
  const res=await request(app,url);assert.equal(res.status,200);const d=await res.json();
  const call=d.entries.find(e=>e.callId==="long-call"&&e.type==="tool");
  assert.equal(call.text,args);assert.equal(call.result,long);assert.equal(call.details.durationMs,1234);assert.equal(call.details.exitCode,7);assert.equal(call.details.status,"failed");
  assert.equal(call.details.records.length,2);
  assert.equal(d.entries.filter(e=>e.callId==="long-call").length,1);
  assert.equal(d.entries.find(e=>e.type==="assistant"&&e.text.endsWith("FULL_END_MARKER")).text,long);
  const image=d.entries.find(e=>e.parts?.some(p=>p.kind==="image"));
  assert.deepEqual(image.parts,[{kind:"text",text:"检查图片"},{kind:"image",src:png},{kind:"image",src:null},{kind:"text",text:"图片后的文字"}]);
  assert.deepEqual(d.entries.find(e=>e.callId==="image-call").resultImages,[png]);
  assert.equal(d.entries.find(e=>e.callId==="native-only"&&e.type==="tool").details.durationMs,200);
  const turn=d.turnRecords.find(r=>r.responseId==="response-2");
  assert.equal(turn.turnId,"turn-2");assert.equal(turn.model,"gpt-demo-2");assert.equal(turn.usage.total,420);assert.equal(turn.usage.cached,100);assert.equal(turn.usage.reasoning,12);assert.equal(turn.turnUsage.total,420);assert.equal(turn.threadUsage.total,585);
  assert.equal(d.turnRecords.some(r=>r.kind==="legacy"),false);
  assert.equal(d.contextCount,3);
  const contexts=await (await request(app,url+"/records?mode=contexts")).json();
  assert.equal(contexts.total,3);assert.deepEqual(contexts.items.map(r=>r.text),["HIDDEN_BASE","HIDDEN_DEVELOPER","HIDDEN_HARNESS"]);
  let page=await (await request(app,url+"/records")).json();assert.equal(page.items.length,30);assert.equal(page.total,records.length+extra.length);assert.equal(page.next,30);
  const rev=page.revision,all=[...page.items];
  while(page.next!==null){page=await (await request(app,url+"/records?offset="+page.next+"&revision="+rev)).json();assert.equal(page.revision,rev);all.push(...page.items);}
  assert.deepEqual(all.map(x=>x.text),before.toString("utf8").trimEnd().split("\n"));
  assert.ok(all.some(x=>x.text.includes("UNPROJECTED_24")));
  assert.equal((await request(app,url+"/records?offset=30")).status,400);
  assert.equal((await request(app,url+"/records?mode=other")).status,400);
  assert.equal((await request(app,url+"/records",{headers:{origin:"https://evil.invalid"}})).status,403);
  assert.deepEqual(await readFile(file),before);
  await appendFile(file,lines([row("unknown_native_type",{marker:"changed"})]));
  assert.equal((await request(app,url+"/records?offset=30&revision="+rev)).status,409);
  await writeFile(path.join(archive,id+".jsonl.zst"),zstdCompressSync(await readFile(file)));await rm(file);
  const compressed=await request(app,url+"/records");assert.equal(compressed.status,200);assert.equal((await compressed.json()).total,all.length+1);
});

test("large plain and compressed sessions retain every timeline entry and full original records",async t=>{
  const {root,file,records,archive}=await fixture(t);
  const app=createWebApp(()=>3210,root);
  const full="x".repeat(8*1024*1024+1024)+"LARGE_OUTPUT_END";
  const extra=[
    row("response_item",{type:"function_call",name:"read_file",call_id:"large-call",arguments:'{"path":"synthetic.log"}'}),
    row("response_item",{type:"function_call_output",call_id:"large-call",output:full}),
    ...Array.from({length:2105},(_,i)=>msg("assistant","Synthetic message "+(i+1))),
  ];
  await appendFile(file,lines(extra));
  const before=await readFile(file);
  assert.ok(before.length>8*1024*1024);
  const check=async(archived)=>{
    const response=await request(app,url);
    assert.equal(response.status,200);
    const d=await response.json();
    assert.equal(d.archived,archived);
    assert.equal(d.records,records.length+extra.length);
    assert.equal(d.entries.length,6+1+2105);
    assert.equal(d.entries.find(e=>e.callId==="large-call").result,full);
    assert.deepEqual(d.entries.slice(-2105).map(e=>e.text),Array.from({length:2105},(_,i)=>"Synthetic message "+(i+1)));
    const first=await (await request(app,url+"/records")).json();
    assert.equal(first.total,records.length+extra.length);
    assert.equal(JSON.parse(first.items.find(r=>r.line===records.length+2).text).payload.output,full);
    const lastOffset=Math.floor((first.total-1)/30)*30;
    const lastResponse=await request(app,url+"/records?offset="+lastOffset+"&revision="+first.revision);
    assert.equal(lastResponse.status,200);
    const last=await lastResponse.json();
    assert.equal(last.next,null);
    assert.equal(last.items.at(-1).line,first.total);
    assert.equal(JSON.parse(last.items.at(-1).text).payload.content[0].text,"Synthetic message 2105");
    const contexts=await request(app,url+"/records?mode=contexts");
    assert.equal(contexts.status,200);
    assert.equal((await contexts.json()).total,3);
  };
  await check(false);
  assert.deepEqual(await readFile(file),before);
  const compressed=path.join(archive,id+".jsonl.zst");
  const compressedBytes=zstdCompressSync(before);
  await writeFile(compressed,compressedBytes);
  await rm(file);
  await check(true);
  assert.deepEqual(await readFile(compressed),compressedBytes);
});


test("Web isolates corrupt session records while CLI remains strict and safe",async t=>{
  const {root,file,dir,archive,database}=await fixture(t);
  const app=createWebApp(()=>3210,root);
  const badId="00000000-0000-4000-8000-000000000002";
  database.prepare("INSERT INTO threads (id,history_mode,name,title,first_user_message,preview) VALUES (?,?,?,?,?,?)").run(badId,"legacy",null,"损坏的测试会话","首条用户消息","首条用户消息");
  const broken=path.join(dir,"damaged.jsonl"),unknown=path.join(archive,"unidentified.jsonl"),compressed=path.join(archive,"damaged.jsonl.zst");
  await writeFile(broken,lines([row("session_meta",{id:badId,title:"损坏的测试会话",timestamp:stamp})])+"{bad}\n");
  await writeFile(unknown,"not json\n");
  await writeFile(compressed,Buffer.from("not zstd"));
  const before=await Promise.all([file,broken,unknown,compressed].map(f=>readFile(f)));
  const response=await request(app,"/api/workspaces/demo/sessions");assert.equal(response.status,200);
  const list=await response.json();
  assert.equal(list.length,4);
  assert.deepEqual(list.find(x=>x.id===id),{id,title:"演示会话",archived:false});
  assert.deepEqual(list.find(x=>x.id===badId),{id:badId,title:"损坏的测试会话",archived:false,error:"SESSION_PARSE_FAILED"});
  assert.equal(list.filter(x=>x.id===null&&x.archived&&x.error==="SESSION_PARSE_FAILED").length,2);
  assert.equal((await request(app,url)).status,200);
  assert.equal((await request(app,url+"/records")).status,200);
  assert.equal((await request(app,"/api/workspaces/demo/sessions/"+badId)).status,500);
  assert.equal((await request(app,"/api/workspaces/demo/sessions/"+badId+"/records")).status,500);
  const {sessions}=await import("../dist/core/session.js");
  await assert.rejects(sessions(root,"demo"));
  for(const [i,f] of [file,broken,unknown,compressed].entries())assert.deepEqual(await readFile(f),before[i]);
});
test("MCP call labels preserve explicit namespaces and recover native service identity for separated results",async t=>{
  const {root,file}=await fixture(t);const app=createWebApp(()=>3210,root);
  await appendFile(file,lines([
    row("response_item",{type:"function_call",namespace:"mcp__kgos",name:"search",call_id:"kgos-search",arguments:'{"q":"test"}'}),
    row("response_item",{type:"function_call",namespace:"mcp__notion",name:"search",call_id:"notion-search",arguments:"{}"}),
    row("response_item",{type:"function_call_output",call_id:"kgos-search",output:"KGOS_RESULT"}),
    row("response_item",{type:"function_call_output",call_id:"notion-search",output:"NOTION_RESULT"}),
    row("response_item",{type:"function_call",name:"search",call_id:"legacy-search",arguments:"{}"}),
    row("event_msg",{type:"item_completed",item:{type:"McpToolCall",id:"legacy-search",server:"demo",tool:"search",status:"completed"}}),
    row("response_item",{type:"function_call_output",call_id:"legacy-search",output:"LEGACY_RESULT"}),
    row("response_item",{type:"function_call",name:"mcp__already__search",namespace:"mcp__already",call_id:"qualified",arguments:"{}"}),
    row("response_item",{type:"function_call_output",call_id:"qualified",output:"ALREADY_RESULT"}),
    row("event_msg",{type:"mcp_tool_call_begin",call_id:"native",invocation:{server:"native",tool:"search"}}),
    row("event_msg",{type:"mcp_tool_call_end",call_id:"native",result:"NATIVE_RESULT"}),
    row("response_item",{type:"function_call",namespace:"multi_agent_v1",name:"spawn_agent",call_id:"other",arguments:"{}"}),
    row("response_item",{type:"function_call_output",call_id:"other",output:"OTHER_RESULT"}),
  ]));
  const res=await request(app,url);assert.equal(res.status,200);const d=await res.json();
  for(const [callId,label] of [["kgos-search","mcp__kgos__search"],["notion-search","mcp__notion__search"],["legacy-search","mcp__demo__search"],["qualified","mcp__already__search"],["native","mcp__native__search"],["other","multi_agent_v1.spawn_agent"]]){
    const entries=d.entries.filter(e=>e.callId===callId);
    assert.ok(entries.length>0,callId);assert.ok(entries.every(e=>e.label===label),JSON.stringify(entries));
  }
  assert.equal(d.entries.find(e=>e.callId==="kgos-search"&&e.type==="result").text,"KGOS_RESULT");
});
