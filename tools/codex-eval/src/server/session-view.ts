import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { createHash } from "node:crypto";
import { sessions } from "../core/session.js";
import { managed, plain } from "../lib/files.js";
import { fail } from "../lib/errors.js";

type Located = Awaited<ReturnType<typeof sessions>>[number];
type Entry = {
  id: string; type: "user" | "assistant" | "reasoning" | "tool" | "result" | "event" | "error";
  time: string | null; label: string; text: string;
  callId?: string; result?: string; resultTime?: string | null; parts?: ImagePart[]; images?: string[]; resultImages?: string[]; details?: ToolDetails;
};
const string = (v: unknown): string | null => typeof v === "string" && v.length ? v : null;
const time = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
const identifier = (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9_.:/-]{1,160}$/.test(v) ? v : null;
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

export async function locateSession(root: string, workspace: string, id: string): Promise<Located> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) fail("INVALID_SESSION_ID", "Invalid session identifier.");
  const match = (await sessions(root, workspace, true, true)).find(item => item.id === id);
  if (!match) fail("SESSION_NOT_FOUND", "Session not found.");
  if (match.error) fail(match.error, "Session record is damaged.");
  return match;
}

export async function sessionSignature(root: string, located: Located) {
  await managed(root, located.path);
  const stat = await fs.lstat(located.path);
  if (!stat.isFile() || stat.nlink !== 1) fail("UNSAFE_PATH", "Invalid session file.");
  return located.path + ":" + located.archived + ":" + stat.dev + ":" + stat.ino + ":" + stat.size + ":" + stat.mtimeMs;
}

async function readSnapshot(root: string, located: Located) {
  await managed(root, located.path);
  const file = await fs.open(located.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1 || !await managed(root, located.path, true)) fail("UNSAFE_PATH", "Invalid session file.");
    const current = await fs.lstat(located.path);
    if (current.dev !== st.dev || current.ino !== st.ino || current.isSymbolicLink()) fail("SESSION_MOVED", "Session moved.");
    let data = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < data.length) {
      const r = await file.read(data, offset, data.length - offset, offset);
      if (!r.bytesRead) fail("SESSION_MOVED", "Session changed during read.");
      offset += r.bytesRead;
    }
    const end = await fs.lstat(located.path);
    if (end.dev !== st.dev || end.ino !== st.ino || end.size < st.size) fail("SESSION_MOVED", "Session changed during read.");
    const compressed = located.path.endsWith(".zst");
    if (compressed) {
      try { data = zstdDecompressSync(data); }
      catch { fail("SESSION_DECOMPRESS_FAILED", "Unable to decompress session."); }
    }
    const partialTail = !located.archived && !compressed && data.length > 0 && data[data.length-1] !== 10;
    if (partialTail) data = data.subarray(0, data.lastIndexOf(10) + 1);
    let text: string;
    try { text = new TextDecoder("utf-8", {fatal:true}).decode(data); }
    catch { fail("SESSION_PARSE_FAILED", "Session is not UTF-8."); }
    return {text, partialTail, sizeBytes: st.size, revision: createHash("sha256").update(data).update(String(partialTail)).update(String(located.archived)).update(String(st.size)).digest("hex")};
  } finally { await file.close(); }
}

type ImagePart = {kind:"text";text:string} | {kind:"image";src:string|null};
type Usage = {input:number|null;output:number|null;total:number|null;cached:number|null;reasoning:number|null};
type TurnRecord = {line:number;kind:"context"|"usage"|"legacy";time:string|null;turnId:string|null;model:string|null;effort:string|null;responseId:string|null;usage:Usage|null;turnUsage:Usage|null;threadUsage:Usage|null};
type ToolDetails = {startedAt:string|null;completedAt:string|null;durationMs:number|null;exitCode:number|null;status:string|null;success:boolean|null;records:{line:number;kind:string;text:string}[]};
const content = (text:string) => ({text});
function usageOf(v:unknown):Usage|null {
  return plain(v)?{input:count(v.input_tokens),output:count(v.output_tokens),total:count(v.total_tokens),cached:count(v.cached_input_tokens??v.cached_tokens),reasoning:count(v.reasoning_output_tokens??v.reasoning_tokens)}:null;
}
function milliseconds(v:unknown) {
  return typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
}
function epochMs(v:unknown) {
  const ms=milliseconds(v);return ms!==null&&Number.isFinite(new Date(ms).getTime())?new Date(ms).toISOString():null;
}
function durationOf(v:unknown) {
  if(!plain(v))return null;
  const secs=milliseconds(v.secs),nanos=milliseconds(v.nanos);
  return secs!==null&&nanos!==null&&nanos<1000000000?secs*1000+nanos/1000000:null;
}
function imageSource(part:Record<string,unknown>):string|null {
  let candidate=part.image_url??part.url;
  if(plain(candidate))candidate=candidate.url;
  if(typeof candidate!=="string"&&typeof part.data==="string"&&typeof(part.mimeType??part.mime_type)==="string")
    candidate="data:"+String(part.mimeType??part.mime_type)+";base64,"+part.data;
  if(typeof candidate!=="string")return null;
  const match=/^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(candidate);
  if(!match||match[2].length%4!==0)return null;
  const bytes=Buffer.from(match[2],"base64");
  const mime=match[1];
  const valid=mime==="png"?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
    mime==="jpeg"?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:
    mime==="gif"?["GIF87a","GIF89a"].includes(bytes.subarray(0,6).toString("ascii")):
    bytes.subarray(0,4).toString("ascii")==="RIFF"&&bytes.subarray(8,12).toString("ascii")==="WEBP";
  return valid?candidate:null;
}
const imageTypes=new Set(["input_image","output_image","image"]);
function splitMessage(p:Record<string,unknown>){
  const visible:ImagePart[]=[];const injected:{label:string;text:string}[]=[];
  if(!Array.isArray(p.content))return {visible,injected};
  const meta=plain(p.internal_chat_message_metadata_passthrough)?p.internal_chat_message_metadata_passthrough:{};
  const kinds=Array.isArray(meta.content_item_kinds)?meta.content_item_kinds:null;
  const records=Array.isArray(meta.content_item_metadata)?meta.content_item_metadata:null;
  for(const [i,part] of p.content.entries()){
    if(!plain(part))continue;
    const info=records?.[i],provenance=plain(info)&&plain(info.provenance)?info.provenance.type:null,kind=kinds?.[i];
    const inferred=typeof part.text==="string"&&(!provenance&&!kind)?(/^# AGENTS\.md instructions for /.test(part.text)?"AGENTS.md":/^<environment_context>/.test(part.text)?"环境上下文":null):null;
    const isInjected=p.role==="system"||p.role==="developer"||(p.role==="user"&&(!!inferred||!!(provenance&&provenance!=="user")||(typeof kind==="string"&&kind!=="unknown"&&!kind.startsWith("user."))));
    if(isInjected){
      const label=p.role==="developer"?"开发者指令":p.role==="system"?"系统指令":inferred??(String(kind).startsWith("agents_md.")||provenance==="agents_md"?"注入 AGENTS.md":String(kind).startsWith("environments.")?"环境上下文":"其他注入上下文");
      injected.push({label,text:typeof part.text==="string"?part.text:toolText(part)});continue;
    }
    if(["input_text","output_text","text"].includes(String(part.type))&&typeof part.text==="string")visible.push({kind:"text",text:part.text});
    else if(imageTypes.has(String(part.type)))visible.push({kind:"image",src:imageSource(part)});
  }
  return {visible,injected};
}
function toolImages(value:unknown):string[] {
  let data=value;
  if(typeof data==="string")try{data=JSON.parse(data);}catch{return [];}
  const parts=Array.isArray(data)?data:plain(data)&&Array.isArray(data.content)?data.content:plain(data)&&Array.isArray(data.content_items)?data.content_items:[];
  return parts.flatMap(part=>{const src=plain(part)&&imageTypes.has(String(part.type))?imageSource(part):null;return src?[src]:[];});
}
function qualifiedToolName(name:string,namespace:string|null):string {
  if(!namespace||name.startsWith(namespace+"__")||name.startsWith(namespace+"."))return name;
  return namespace+(namespace.startsWith("mcp__")?"__":".")+name;
}
function nativeToolEvent(p:Record<string,unknown>,line:number,timestamp:string|null) {
  const kind=String(p.type);
  const begin=["exec_command_begin","mcp_tool_call_begin","dynamic_tool_call_request","patch_apply_begin","web_search_begin"].includes(kind);
  const end=["exec_command_end","mcp_tool_call_end","dynamic_tool_call_response","patch_apply_end","web_search_end"].includes(kind);
  const item=plain(p.item)?p.item:null;
  const itemType=String(item?.type??"").replace(/_/g,"").toLowerCase();
  const lifecycle=["item_started","item_completed"].includes(kind)&&["commandexecution","mcptoolcall","dynamictoolcall","filechange","websearch","imageview","imagegeneration"].includes(itemType);
  if(!begin&&!end&&!lifecycle)return null;
  const payload=lifecycle?item!:p;
  const callId=string(lifecycle?payload.id:p.call_id);
  if(!callId)return null;
  const start=begin||kind==="item_started",finish=end||kind==="item_completed";
  const invocation=plain(payload.invocation)?payload.invocation:null;
  const service=string(payload.server)??string(invocation?.server);
  const tool=string(payload.tool)??string(invocation?.tool);
  const mcpName=(kind.startsWith("mcp_tool_call_")||itemType==="mcptoolcall")&&service&&tool?qualifiedToolName(tool,"mcp__"+service):null;
  const name=mcpName??string(payload.name)??tool??(kind.startsWith("exec_command")?"Shell 调用":kind);
  const durationMs=milliseconds(payload.duration_ms)??durationOf(payload.duration)??milliseconds(p.duration_ms);
  const exitCode=typeof payload.exit_code==="number"&&Number.isSafeInteger(payload.exit_code)?payload.exit_code:null;
  const record={line,kind,text:JSON.stringify(p,null,2)};
  const data={startedAt:start?epochMs(p.started_at_ms)??timestamp:epochMs(p.started_at_ms),completedAt:finish?epochMs(p.completed_at_ms)??timestamp:null,
    durationMs,exitCode,status:identifier(payload.status),success:typeof payload.success==="boolean"?payload.success:null,records:[record]};
  return {callId,name,mcpName,start,finish,data,body:toolText(start?(invocation??payload.arguments??payload.command??payload.action??payload):payload.result??payload.output??payload.content_items??payload)};
}
function mergeToolDetails(previous:ToolDetails|undefined,next:ToolDetails):ToolDetails {
  return {startedAt:next.startedAt??previous?.startedAt??null,completedAt:next.completedAt??previous?.completedAt??null,
    durationMs:next.durationMs??previous?.durationMs??null,exitCode:next.exitCode??previous?.exitCode??null,
    status:next.status??previous?.status??null,success:next.success??previous?.success??null,records:[...(previous?.records??[]),...next.records]};
}

function toolText(v: unknown) {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "";
  // Structured tool result content is rendered as inert text, never executable HTML.
  return JSON.stringify(v, null, 2);
}

export async function sessionSnapshot(root: string, located: Located, id: string) {
  const raw = await readSnapshot(root, located);
  const entries: Entry[] = [];
  const calls = new Map<string, string>();
  const nativeMcpNames=new Map<string,string>();
  const toolDetails=new Map<string,ToolDetails>();
  const nativeOnly:{callId:string;entry:Entry}[]=[];
  const turnRecords:TurnRecord[]=[];
  const turnModels=new Map<string,string>();
  const contextLines=new Set<number>();
  let nativeId: string | null = null, title: string | null = null, createdAt: string | null = null, updatedAt: string | null = null;
  let codexVersion: string | null = null, model: string | null = null;
  const models = new Set<string>();
  let records = 0, omitted = 0;
  let usage: {input: number | null; output: number | null; total: number | null} | null = null;
  let lastEvent: {type:string;time:string|null} | null = null;
  const push = (item: Entry) => { entries.push(item); };
  const lines = raw.text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    records++;
    let row: unknown;
    try { row = JSON.parse(line); } catch { fail("SESSION_PARSE_FAILED", "Invalid complete session record."); }
    if (!plain(row)) fail("SESSION_PARSE_FAILED", "Invalid session record.");
    const timestamp = time(row.timestamp);
    if (timestamp && (!updatedAt || timestamp > updatedAt)) updatedAt = timestamp;
    const p = plain(row.payload) ? row.payload : {};
    const base = {id: String(index + 1), time: timestamp};
    if (row.type === "session_meta") {
      const next = string(p.id);
      if (nativeId && next && next !== nativeId) fail("SESSION_ID_CONFLICT", "Conflicting native session IDs.");
      nativeId = next ?? nativeId;
      title = string(p.title) ?? title;
      createdAt = time(p.timestamp) ?? createdAt;
      codexVersion = identifier(p.cli_version) ?? codexVersion;
      if(typeof p.base_instructions==="string")contextLines.add(index+1);
      omitted++; continue;
    }
    if (row.type === "turn_context") {
      model = identifier(p.model) ?? model;
      if (model) models.add(model);
      const turnId=string(p.turn_id),recordModel=identifier(p.model);if(turnId&&recordModel)turnModels.set(turnId,recordModel);
      turnRecords.push({line:index+1,kind:"context",time:timestamp,turnId,model:recordModel,effort:identifier(p.effort??p.reasoning_effort??p.model_reasoning_effort),responseId:null,usage:null,turnUsage:null,threadUsage:null});
      omitted++; continue;
    }
    if (row.type === "token_usage_record") {
      if (plain(p.usage)) usage = {input:count(p.usage.input_tokens),output:count(p.usage.output_tokens),total:count(p.usage.total_tokens)};
      const turnId=string(p.turn_id);turnRecords.push({line:index+1,kind:"usage",time:timestamp,turnId,model:identifier(p.model)??(turnId?turnModels.get(turnId)??null:null),effort:null,responseId:string(p.response_id),usage:usageOf(p.usage),turnUsage:usageOf(p.turn_token_usage),threadUsage:usageOf(p.thread_token_usage)});
      omitted++; continue;
    }
    if (row.type === "response_item") {
      if (p.type === "message") {
        const {visible,injected}=splitMessage(p);if(injected.length)contextLines.add(index+1);
        const text=visible.map(part=>part.kind==="text"?part.text:part.src?"（内嵌图片）":"（图片未内嵌或格式不支持）").join("\n\n");
        if ((p.role==="user"||p.role==="assistant")&&visible.length) push({...base,type:p.role,label:p.role==="user"?"用户":"助手",text,...(visible.some(part=>part.kind==="image")?{parts:visible}:{})});else omitted++;
        continue;
      }
      if (p.type === "reasoning") {
        // Only explicitly recorded summaries. Never expose encrypted/raw reasoning.
        const text = Array.isArray(p.summary) ? p.summary.filter(x=>plain(x)&&x.type==="summary_text"&&typeof x.text==="string").map(x=>x.text as string).join("\n\n") : "";
        if (text) push({...base,type:"reasoning",label:"推理摘要",...content(text)});
        else omitted++;
        continue;
      }
      if (["function_call","custom_tool_call"].includes(String(p.type))) {
        const name=string(p.name), label=name?qualifiedToolName(name,string(p.namespace)):"工具调用", callId = string(p.call_id) ?? undefined;
        if (callId) calls.set(callId,label);
        push({...base,type:"tool",label,callId,...content(toolText(p.arguments??p.input))}); continue;
      }
      if (["function_call_output","custom_tool_call_output"].includes(String(p.type))) {
        const callId = string(p.call_id) ?? undefined;
        const output = content(toolText(p.output));
        const images=toolImages(p.output);
        const prior = entries.at(-1);
        if (prior?.type === "tool" && callId && prior.callId === callId && prior.result === undefined) {
          prior.result=output.text;prior.resultTime=timestamp;if(images.length)prior.resultImages=images;
        } else push({...base,type:"result",label:callId?calls.get(callId)??"工具结果":"工具结果",callId,...output,...(images.length?{images}:{})});
        continue;
      }
      if (p.type === "web_search_call" || p.type === "local_shell_call") {
        push({...base,type:"tool",label:p.type==="web_search_call"?"网页搜索":"Shell 调用",...content(toolText(p.action??p.status))});continue;
      }
      omitted++;continue;
    }
    if (row.type === "event_msg") {
      if(p.type==="token_count"&&plain(p.info))turnRecords.push({line:index+1,kind:"legacy",time:timestamp,turnId:string(p.turn_id),model:null,effort:null,responseId:null,usage:usageOf(p.info.last_token_usage),turnUsage:null,threadUsage:usageOf(p.info.total_token_usage)});
      const native=nativeToolEvent(p,index+1,timestamp);if(native){if(native.mcpName)nativeMcpNames.set(native.callId,native.mcpName);toolDetails.set(native.callId,mergeToolDetails(toolDetails.get(native.callId),native.data));nativeOnly.push({callId:native.callId,entry:{...base,type:native.finish?"result":"tool",label:native.name,callId:native.callId,text:native.body}});omitted++;continue;}
      if (p.type === "thread_name_updated") {title=string(p.thread_name)??title;omitted++;continue;}
      const labels: Record<string,string> = {task_started:"任务开始",task_complete:"任务完成记录",turn_aborted:"轮次中止记录",error:"错误记录"};
      const kind=typeof p.type==="string"?p.type:"";
      if (Object.hasOwn(labels,kind)) {
        const description = kind==="error" ? string(p.message)??"原生错误事件" : kind==="turn_aborted" ? string(p.reason)??"原生中止事件" : "";
        lastEvent={type:kind,time:timestamp};
        push({...base,type:kind==="error"?"error":"event",label:labels[kind],...content(description)});
      } else omitted++;
      continue;
    }
    omitted++;
  }
  if (nativeId !== id) fail("SESSION_ID_CONFLICT", "Session identity could not be confirmed.");
  // Native lifecycle records supplement function-call evidence without duplicating the normal timeline.
  const projected=new Set(entries.filter(e=>e.callId&&(e.type==="tool"||e.type==="result")).map(e=>e.callId));
  for(const n of nativeOnly)if(!projected.has(n.callId)){push(n.entry);omitted--;}
  const attached=new Set<string>();for(const e of entries){if(e.callId&&!attached.has(e.callId)&&toolDetails.has(e.callId)){e.details=toolDetails.get(e.callId);attached.add(e.callId);}}
  for(const e of entries)if(e.callId&&(e.type==="tool"||e.type==="result")){
    const recorded=calls.get(e.callId);
    const native=nativeMcpNames.get(e.callId);
    // Prefer an explicit namespaced response item; use the matching native MCP event
    // for legacy bare tool names and native-only results.
    if(recorded?.startsWith("mcp__"))e.label=recorded;
    else if(native)e.label=native;
    else if(recorded)e.label=recorded;
  }
  entries.sort((a,b)=>Number(a.id)-Number(b.id));
  const modern=turnRecords.some(r=>r.kind==="usage");
  return {
    id, title:title?.slice(0,512)??null, createdAt, updatedAt, model, models:[...models], codexVersion, archived:located.archived,
    sizeBytes:raw.sizeBytes, records, omitted, partialTail:raw.partialTail, revision:raw.revision, usage, lastEvent, entries,
    contextCount:contextLines.size,turnRecords:modern?turnRecords.filter(r=>r.kind!=="legacy"):turnRecords,
  };
}

export async function sessionEvidence(root:string,located:Located,id:string,mode:string,offsetValue:string,expected?:string) {
  if(!["raw","contexts"].includes(mode)||!/^(0|[1-9]\d*)$/.test(offsetValue)||!Number.isSafeInteger(Number(offsetValue))||
      (expected!==undefined&&!/^[0-9a-f]{64}$/.test(expected))||(Number(offsetValue)>0&&!expected))fail("INVALID_RECORD_PAGE","Invalid record page.");
  const raw=await readSnapshot(root,located);
  if(expected&&raw.revision!==expected)fail("SESSION_REVISION_CHANGED","Session changed; refresh records.");
  const lines=raw.text.split("\n");if(lines.at(-1)==="")lines.pop();
  const rows:{line:number;label:string;text:string}[]=[];
  let nativeId:string|null=null;
  for(const [i,line] of lines.entries()){
    if(!line.trim()){if(mode==="raw")rows.push({line:i+1,label:"空行",text:line});continue;}
    let row:unknown;
    try{row=JSON.parse(line);}catch{fail("SESSION_PARSE_FAILED","Invalid complete session record.");}
    if(!plain(row))fail("SESSION_PARSE_FAILED","Invalid session record.");
    const p=plain(row.payload)?row.payload:{};
    if(row.type==="session_meta"){
      const next=string(p.id);if(nativeId&&next&&next!==nativeId)fail("SESSION_ID_CONFLICT","Conflicting native session IDs.");nativeId=next??nativeId;
    }
    if(mode==="raw")rows.push({line:i+1,label:String(row.type??"未知记录")+(typeof p.type==="string"?" / "+p.type:""),text:line});
    else if(row.type==="session_meta"&&typeof p.base_instructions==="string")rows.push({line:i+1,label:"会话基础指令",text:p.base_instructions});
    else if(row.type==="response_item"&&p.type==="message")for(const context of splitMessage(p).injected)rows.push({line:i+1,...context});
  }
  if(nativeId!==id)fail("SESSION_ID_CONFLICT","Session identity could not be confirmed.");
  const offset=Number(offsetValue),pageSize=30;
  if(offset>rows.length)fail("INVALID_RECORD_PAGE","Record offset out of range.");
  const items=rows.slice(offset,offset+pageSize);
  return {id,mode,revision:raw.revision,offset,total:rows.length,partialTail:raw.partialTail,items,next:offset+items.length<rows.length?offset+items.length:null};
}
