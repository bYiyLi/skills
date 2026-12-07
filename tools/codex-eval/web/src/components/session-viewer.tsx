import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ChevronRight, CircleAlert, Info, MessageSquare, Pause, Play, RefreshCw, Terminal, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReadFailure, Field, useRead } from "@/components/resource-view";

type ImagePart={kind:"text";text:string}|{kind:"image";src:string|null};
type UsageDetails={input:number|null;output:number|null;total:number|null;cached:number|null;reasoning:number|null};
type TurnRecord={line:number;kind:"context"|"usage"|"legacy";time:string|null;turnId:string|null;model:string|null;effort:string|null;responseId:string|null;usage:UsageDetails|null;turnUsage:UsageDetails|null;threadUsage:UsageDetails|null};
type ToolDetails={startedAt:string|null;completedAt:string|null;durationMs:number|null;exitCode:number|null;status:string|null;success:boolean|null;records:{line:number;kind:string;text:string}[]};
type EvidenceMode="raw"|"contexts";
type EvidencePage={id:string;mode:EvidenceMode;revision:string;offset:number;total:number;partialTail:boolean;items:{line:number;label:string;text:string}[];next:number|null};

type Entry = {
  id:string; type:"user"|"assistant"|"reasoning"|"tool"|"result"|"event"|"error";
  time:string|null; label:string; text:string;
  callId?:string; result?:string; resultTime?:string|null; parts?:ImagePart[]; images?:string[]; resultImages?:string[]; details?:ToolDetails;
};
type Snapshot = {
  id:string; title:string|null; createdAt:string|null; updatedAt:string|null;
  model:string|null; models:string[]; codexVersion:string|null; archived:boolean;
  sizeBytes:number; records:number; omitted:number; partialTail:boolean; revision:string;
  usage:{input:number|null;output:number|null;total:number|null}|null;
  lastEvent:{type:string;time:string|null}|null; entries:Entry[]; contextCount:number; turnRecords:TurnRecord[];
};
type Connection = "loading"|"connecting"|"observing"|"archived"|"reconnecting"|"read-error"|"error";
const connectionLabels:Record<Connection,string> = {
  loading:"正在读取",connecting:"正在连接",observing:"实时观察",archived:"历史会话",
  reconnecting:"连接中断，重连中", "read-error":"记录读取异常",error:"读取失败",
};
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const nullable=(v:unknown)=>v===null||typeof v==="string";
const integer=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const nullableInteger=(v:unknown)=>v===null||integer(v);
const isImage=(v:unknown):v is string=>typeof v==="string"&&/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);
const imageList=(v:unknown)=>Array.isArray(v)&&v.every(isImage);
const nullableNumber=(v:unknown)=>v===null||(typeof v==="number"&&Number.isFinite(v)&&v>=0);
function validUsage(v:unknown){return v===null||(obj(v)&&["input","output","total","cached","reasoning"].every(k=>nullableInteger(v[k])));}
function validTurn(v:unknown){return obj(v)&&integer(v.line)&&["context","usage","legacy"].includes(String(v.kind))&&nullable(v.time)&&nullable(v.turnId)&&nullable(v.model)&&nullable(v.effort)&&nullable(v.responseId)&&validUsage(v.usage)&&validUsage(v.turnUsage)&&validUsage(v.threadUsage);}
function validToolDetails(v:unknown){return obj(v)&&nullable(v.startedAt)&&nullable(v.completedAt)&&nullableNumber(v.durationMs)&&(v.exitCode===null||(typeof v.exitCode==="number"&&Number.isSafeInteger(v.exitCode)))&&nullable(v.status)&&(v.success===null||typeof v.success==="boolean")&&Array.isArray(v.records)&&v.records.every(r=>obj(r)&&integer(r.line)&&typeof r.kind==="string"&&typeof r.text==="string");}
function validParts(v:unknown){return Array.isArray(v)&&v.every(p=>obj(p)&&((p.kind==="text"&&typeof p.text==="string")||(p.kind==="image"&&(p.src===null||isImage(p.src)))));}
function validEvidence(v:unknown):v is EvidencePage{return obj(v)&&typeof v.id==="string"&&(v.mode==="raw"||v.mode==="contexts")&&typeof v.revision==="string"&&/^[0-9a-f]{64}$/.test(v.revision)&&integer(v.offset)&&integer(v.total)&&typeof v.partialTail==="boolean"&&nullableInteger(v.next)&&Array.isArray(v.items)&&v.items.every(r=>obj(r)&&integer(r.line)&&typeof r.label==="string"&&typeof r.text==="string");}

function valid(v:unknown):v is Snapshot {
  return obj(v)&&typeof v.id==="string"&&nullable(v.title)&&nullable(v.createdAt)&&nullable(v.updatedAt)&&nullable(v.model)&&nullable(v.codexVersion)&&
    typeof v.archived==="boolean"&&integer(v.sizeBytes)&&integer(v.records)&&integer(v.omitted)&&typeof v.partialTail==="boolean"&&typeof v.revision==="string"&&
    Array.isArray(v.models)&&v.models.every(x=>typeof x==="string")&&
    (v.usage===null||(obj(v.usage)&&nullableInteger(v.usage.input)&&nullableInteger(v.usage.output)&&nullableInteger(v.usage.total)))&&
    (v.lastEvent===null||(obj(v.lastEvent)&&typeof v.lastEvent.type==="string"&&nullable(v.lastEvent.time)))&&
    integer(v.contextCount)&&Array.isArray(v.turnRecords)&&v.turnRecords.every(validTurn)&&
    Array.isArray(v.entries)&&v.entries.every(e=>obj(e)&&typeof e.id==="string"&&["user","assistant","reasoning","tool","result","event","error"].includes(String(e.type))&&
      nullable(e.time)&&typeof e.label==="string"&&typeof e.text==="string"&&
      (e.callId===undefined||typeof e.callId==="string")&&(e.result===undefined||typeof e.result==="string")&&
      (e.resultTime===undefined||nullable(e.resultTime))&&(e.parts===undefined||validParts(e.parts))&&
      (e.images===undefined||imageList(e.images))&&(e.resultImages===undefined||imageList(e.resultImages))&&(e.details===undefined||validToolDetails(e.details)));
}
function useSession(workspace:string,id:string,revision:number) {
  const [data,setData]=useState<Snapshot|null>(null);
  const [connection,setConnection]=useState<Connection>("loading");
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    let source:EventSource|null=null;
    let archived=false;
    const url="/api/workspaces/"+encodeURIComponent(workspace)+"/sessions/"+encodeURIComponent(id);
    const update=(v:unknown)=>{
      if(!valid(v)||v.id!==id)throw Error("Invalid session data");
      if(controller.signal.aborted)return;
      setData(previous=>previous?.revision===v.revision?previous:v);
      archived=v.archived;
      if(archived){setConnection("archived");source?.close();}
    };
    setConnection("loading");setError("");
    fetch(url,{cache:"no-store",signal:controller.signal}).then(async response=>{
      if(!response.ok)throw Error(response.status===404?"该会话不存在或已移动。":"无法读取会话记录。");
      update(await response.json());
      if(controller.signal.aborted||archived)return;
      setConnection("connecting");
      source=new EventSource(url+"/events");
      source.addEventListener("snapshot",event=>{
        try {update(JSON.parse(event.data));if(!archived)setConnection("observing");}
        catch {if(!controller.signal.aborted)setConnection("read-error");}
      });
      source.addEventListener("heartbeat",()=>{if(!controller.signal.aborted&&!archived)setConnection("observing")});
      source.addEventListener("read-error",()=>{if(!controller.signal.aborted)setConnection("read-error")});
      source.onerror=()=>{if(!controller.signal.aborted&&!archived)setConnection("reconnecting")};
    }).catch(e=>{if(!controller.signal.aborted){setError(e instanceof Error?e.message:"无法读取会话记录。");setConnection("error");}});
    return ()=>{controller.abort();source?.close()};
  },[workspace,id,revision]);
  return {data,connection,error};
}
function displayTime(value:string|null,short=false) {
  if(!value)return "未记录";
  const d=new Date(value);
  if(!Number.isFinite(d.getTime()))return "未记录";
  return short?d.toLocaleTimeString("zh-CN",{hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"}):d.toLocaleString("zh-CN",{hour12:false});
}
function Text({value,code=false}:{value:string;code?:boolean}){
  return code?<pre className="session-code" tabIndex={0} aria-label="完整文本内容">{value||"（无记录内容）"}</pre>:<div className={"session-message-text"+(value.length>12000?" session-long-message":"")} tabIndex={value.length>12000?0:undefined}>{value}</div>;
}
function InlineImages({images}:{images?:string[]}){
  return images?.length?<div className="session-images">{images.map((src,i)=><img key={i} src={src} alt={"原生记录中的内嵌图片 "+(i+1)} loading="lazy" decoding="async"/>)}</div>:null;
}
function MessageBody({entry:e}:{entry:Entry}){
  return e.parts?<div className="session-message-parts">{e.parts.map((part,i)=>part.kind==="text"?<Text key={i} value={part.text}/>:part.src?<InlineImages key={i} images={[part.src]}/>:<p key={i} className="session-note">图片未内嵌或格式不支持，请查看原生记录。</p>)}</div>:<Text value={e.text}/>;
}
function CallMetadata({entry:e}:{entry:Entry}){
  const d=e.details;
  const interval=e.time&&e.resultTime?Date.parse(e.resultTime)-Date.parse(e.time):NaN;
  const elapsed=Number.isFinite(interval)&&interval>=0?interval:null;
  return <dl className="session-call-fields">
    <Field label="调用 ID"><code>{e.callId??"未记录"}</code></Field>
    <Field label={e.type==="result"?"返回记录时间":"调用记录时间"}>{displayTime(e.time)}</Field>
    {e.resultTime!==undefined&&<Field label="返回记录时间">{displayTime(e.resultTime)}</Field>}
    {d?.startedAt&&<Field label="开始时间（原生事件）">{displayTime(d.startedAt)}</Field>}
    {d?.completedAt&&<Field label="结束时间（原生事件）">{displayTime(d.completedAt)}</Field>}
    <Field label="执行耗时">{d?.durationMs!=null?d.durationMs+" ms":"未记录"}</Field>
    {d?.durationMs==null&&elapsed!==null&&<Field label="调用至返回记录间隔">{elapsed} ms（非实际执行耗时）</Field>}
    <Field label="退出码">{d?.exitCode??"未记录"}</Field>
    {d?.status&&<Field label="原生状态">{d.status}</Field>}
    {d?.success!=null&&<Field label="原生成功标志">{d.success?"true":"false"}</Field>}
    <Field label="原始记录行">第 {e.id} 行</Field>
  </dl>;
}
function TimelineEntry({entry:e}:{entry:Entry}){
  if(e.type==="user"||e.type==="assistant")return <article className={"session-message session-"+e.type} aria-label={e.label}>
    <div className="session-message-label">{e.label}<time>{displayTime(e.time,true)}</time></div>
    <div className="session-message-body"><MessageBody entry={e}/></div>
  </article>;
  if(e.type==="event"||e.type==="error")return <div className={"session-event"+(e.type==="error"?" session-error-event":"")}>
    {e.type==="error"&&<CircleAlert className="size-4 shrink-0" aria-hidden="true"/>}<span>{e.label}</span>
    {e.text&&<span className="session-event-text">{e.text}</span>}<time>{displayTime(e.time,true)}</time>
  </div>;
  const Icon=e.type==="reasoning"?MessageSquare:e.type==="tool"?Wrench:Terminal;
  return <details className="session-tool">
    <summary><ChevronRight className="session-tool-chevron" aria-hidden="true"/><Icon className="size-4 shrink-0" aria-hidden="true"/>
      <span className="session-tool-name">{e.type==="reasoning"?e.label:e.type==="result"?e.label+" · 工具结果":e.label}</span>
      <span className="session-note session-tool-state">{e.type==="reasoning"?"摘要":e.type==="result"||e.result!==undefined?"结果已记录":"调用记录"}</span>
      <time>{displayTime(e.time,true)}</time>
    </summary>
    <div className="session-tool-content">
      {e.type!=="reasoning"&&<CallMetadata entry={e}/>}
      <h3>{e.type==="reasoning"?"记录的推理摘要":e.type==="tool"?"调用参数":"执行结果"}</h3>
      <Text value={e.text} code={e.type!=="reasoning"}/><InlineImages images={e.images}/>
      {e.result!==undefined&&<><h3 className="mt-4">执行结果 <time>{displayTime(e.resultTime??null,true)}</time></h3><Text value={e.result} code/><InlineImages images={e.resultImages}/></>}
      {!!e.details?.records.length&&<details className="session-native-detail"><summary>原生执行事件 · {e.details.records.length} 条</summary>{e.details.records.map(r=><div key={r.line} className="mt-3"><h3>第 {r.line} 行 · {r.kind}</h3><Text value={r.text} code/></div>)}</details>}
    </div>
  </details>;
}
function UsageLine({label,value}:{label:string;value:UsageDetails}){
  return <Field label={label}><span>{value.input??"未知"} 输入 / {value.output??"未知"} 输出 / {value.total??"未知"} 总计</span><small>缓存输入 {value.cached??"未知"} · 推理输出 {value.reasoning??"未知"}</small></Field>;
}
function TurnRecords({records}:{records:TurnRecord[]}){
  return <details className="session-native-detail session-turns">
    <summary>每轮模型与 Token · {records.length} 条记录</summary>
    <p className="session-note">按原生轮次 ID 和记录顺序展示。单次响应、轮次累计与会话累计分开，不重复加总；旧格式仅展示原生采样值。</p>
    {records.length===0?<p className="session-note">没有可识别的轮次记录。</p>:records.map(r=><section className="session-turn-record" key={r.line} aria-label={"原生轮次记录 "+r.line}>
      <h3>{r.kind==="context"?"轮次配置":r.kind==="usage"?"响应 Token 记录":"旧格式 Token 采样"} <time>{displayTime(r.time,true)}</time></h3>
      <dl className="session-call-fields"><Field label="轮次 ID"><code>{r.turnId??"未记录"}</code></Field>
        <Field label="记录的模型">{r.model??"未记录"}</Field>{r.effort&&<Field label="推理强度">{r.effort}</Field>}
        {r.responseId&&<Field label="响应 ID"><code>{r.responseId}</code></Field>}
        {r.usage&&<UsageLine label={r.kind==="legacy"?"最近响应采样":"本次响应"} value={r.usage}/>}
        {r.turnUsage&&<UsageLine label="轮次累计 Token" value={r.turnUsage}/>}
        {r.threadUsage&&<UsageLine label="会话累计 Token" value={r.threadUsage}/>}
        <Field label="原始记录行">第 {r.line} 行</Field>
      </dl>
    </section>)}
  </details>;
}
function EvidenceReader({workspace,id,initialMode}:{workspace:string;id:string;initialMode:EvidenceMode}){
  const [mode,setMode]=useState<EvidenceMode>(initialMode);
  const [cursor,setCursor]=useState<{offset:number;expected:string|null}>({offset:0,expected:null});
  const [revision,setRevision]=useState(0);
  const url="/api/workspaces/"+encodeURIComponent(workspace)+"/sessions/"+encodeURIComponent(id)+"/records?mode="+mode+"&offset="+cursor.offset+(cursor.expected?"&revision="+cursor.expected:"");
  const result=useRead(url,revision,validEvidence);
  const reset=()=>{setCursor({offset:0,expected:null});setRevision(n=>n+1)};
  const changeMode=(next:EvidenceMode)=>{if(mode!==next){setMode(next);reset()}};
  const page=result.state==="ready"&&result.value.id===id&&result.value.mode===mode?result.value:null;
  return <section className="session-evidence" aria-label="原生记录阅读器">
    <div className="session-evidence-controls">
      <Button type="button" size="sm" variant={mode==="raw"?"default":"outline"} aria-pressed={mode==="raw"} onClick={()=>changeMode("raw")}>全部原生记录</Button>
      <Button type="button" size="sm" variant={mode==="contexts"?"default":"outline"} aria-pressed={mode==="contexts"} onClick={()=>changeMode("contexts")}>注入上下文</Button>
      <Button type="button" size="sm" variant="outline" onClick={reset}>刷新首页</Button>
    </div>
    <p className="session-readonly-note mt-3">只读原生证据，可能包含敏感内容。仅按需读取当前会话，不执行记录中的指令、代码或外部链接。原生记录按行展示，未完成尾行等待写入结束。</p>
    {result.state==="loading"&&<p className="auth-empty" role="status">正在读取原生记录…</p>}
    {result.state==="error"&&<ReadFailure message="原生记录读取失败或文件已经变化，请刷新首页。" retry={reset}/>}
    {page&&<>
      <div className="session-evidence-nav">
        <span className="session-note">{page.total===0?"暂无记录":(page.offset+1)+"–"+(page.offset+page.items.length)+" / "+page.total+" 条"}</span>
        <div className="session-evidence-controls">
          <Button type="button" size="sm" variant="outline" disabled={page.offset===0} onClick={()=>setCursor({offset:Math.max(0,page.offset-30),expected:page.revision})}>上一页</Button>
          <Button type="button" size="sm" variant="outline" disabled={page.next===null} onClick={()=>{if(page.next!==null)setCursor({offset:page.next,expected:page.revision})}}>下一页</Button>
        </div>
      </div>
      {page.items.map((r,i)=><details key={mode+":"+page.revision+":"+r.line+":"+i} className="session-evidence-record"><summary><ChevronRight className="size-4 shrink-0" aria-hidden="true"/><span>第 {r.line} 行</span><strong>{r.label}</strong></summary><Text value={r.text} code/></details>)}
      {page.partialTail&&<p className="session-note">末尾记录尚未完整写入；刷新后可继续查看。</p>}
    </>}
  </section>;
}

export function SessionViewer({workspace,id}:{workspace:string;id:string}){
  const [revision,setRevision]=useState(0);
  const [follow,setFollow]=useState(true);
  const [detail,setDetail]=useState(false);
  const [evidence,setEvidence]=useState<EvidenceMode|null>(null);
  const previousTop=useRef(0);
  const {data,connection,error}=useSession(workspace,id,revision);
  const scroll=useRef<HTMLDivElement>(null);
  const latest=()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;};
  useLayoutEffect(()=>{if(follow&&!evidence)latest()},[data?.revision,follow,evidence]);
  useLayoutEffect(()=>{if(scroll.current)scroll.current.scrollTop=evidence?0:previousTop.current},[evidence]);
  const openEvidence=(mode:EvidenceMode)=>{previousTop.current=scroll.current?.scrollTop??0;setFollow(false);setEvidence(mode)};
  const onScroll=()=>{const el=scroll.current;if(el&&el.scrollHeight-el.scrollTop-el.clientHeight>96&&follow)setFollow(false)};
  const reload=()=>setRevision(n=>n+1);
  const title=data?.title||"未命名会话";
  const usage=data?.usage;
  return <section className="session-page" aria-label="会话阅读器">
    <header className="session-header">
      <div className="session-header-inner">
        <div className="session-heading">
          <p className="session-note">{workspace}</p>
          <h2>{title}</h2>
          <p className="session-meta-line">{data?.model??"模型未记录"}<span>·</span>Codex {data?.codexVersion??"版本未记录"}{data?.archived&&<><span>·</span>已归档</>}</p>
        </div>
        <div className="session-header-actions">
          {!evidence&&<Button type="button" size="sm" variant="outline" aria-expanded={detail} onClick={()=>{if(!detail){setFollow(false);if(scroll.current)scroll.current.scrollTop=0;}setDetail(v=>!v)}}><Info aria-hidden="true"/>会话详情</Button>}
          <Button type="button" size="sm" variant="outline" onClick={()=>evidence?setEvidence(null):openEvidence("raw")}>{evidence?"返回会话":"原生记录"}</Button>
          {!evidence&&<Button type="button" size="sm" variant="outline" disabled={connection==="loading"} onClick={reload}><RefreshCw aria-hidden="true"/>刷新</Button>}
        </div>
      </div>
    </header>
    <div className="session-scroll" ref={scroll} onScroll={onScroll}>
      <div className="session-content">
        {evidence?<EvidenceReader workspace={workspace} id={id} initialMode={evidence}/>:<>
        {detail&&data&&<section className="session-detail" aria-label="会话详情">
          <dl className="auth-fields">
            <Field label="会话 ID"><code>{data.id}</code></Field>
            <Field label="所属实验">{workspace}</Field>
            <Field label="创建时间">{displayTime(data.createdAt)}</Field>
            <Field label="更新时间">{displayTime(data.updatedAt)}</Field>
            <Field label="记录的模型">{data.models.length?data.models.join("、"):"未记录"}</Field>
            <Field label="Codex 版本">{data.codexVersion??"未记录"}</Field>
            <Field label="会话文件">{data.archived?"已归档":"普通会话"} · {(data.sizeBytes/1024).toFixed(1)} KiB</Field>
            <Field label="原生记录">{data.records} 条 · {data.omitted} 条未展示</Field>
            {usage&&<Field label="最近响应 Token">{usage.input??"未知"} 输入 / {usage.output??"未知"} 输出 / {usage.total??"未知"} 总计</Field>}
            {data.lastEvent&&<Field label="最近任务事件">{({task_started:"任务开始",task_complete:"任务完成记录",turn_aborted:"轮次中止记录",error:"错误记录"} as Record<string,string>)[data.lastEvent.type]??"未识别"}<small>{displayTime(data.lastEvent.time)}</small></Field>}
          </dl>
          <div className="mt-4"><Button type="button" variant="outline" size="sm" onClick={()=>openEvidence("contexts")}>查看注入上下文（{data.contextCount} 行）</Button></div>
          <TurnRecords records={data.turnRecords}/>
          <p className="session-note">依据原始会话记录，不代表当前进程状态。正文和工具结果可能包含作者写入的敏感内容。</p>
        </section>}
        {!data&&connection==="loading"&&<p className="auth-empty" role="status">正在读取会话…</p>}
        {!data&&connection==="error"&&<ReadFailure message={error||"无法读取会话。"} retry={reload}/>}
        {data&&<>
          <p className="session-readonly-note">只读记录 · 内容来自原生会话文件，可能含敏感信息。注入上下文及其他记录可在原生记录查看；对话中仅展示已记录的推理摘要。</p>
          {data.entries.length===0?<div className="auth-empty auth-empty-state"><MessageSquare aria-hidden="true" className="size-8"/><h3>暂无可展示的会话内容</h3><p>文件存在，但尚无支持的消息或执行记录。</p></div>:
            <div className="session-timeline">{data.entries.map(e=><TimelineEntry key={e.id} entry={e}/>)}</div>}
          {data.partialTail&&<p className="session-note" role="status">末尾记录尚未完整写入，等待下一次更新。</p>}
          {connection==="error"&&<ReadFailure message={error+" 已保留上次读取结果。"} retry={reload}/>}
        </>}
        </>}
      </div>
    </div>
    <footer className="session-footer"><div className="session-footer-inner">
      <div className="session-connection" role="status"><span className={"session-dot"+(connection==="observing"?" online":connection==="read-error"||connection==="error"?" warning":"")}/>{connectionLabels[connection]}</div>
      {evidence?<p className="session-note">原生记录 · 分页阅读</p>:<div className="session-footer-actions">
        <Button type="button" size="sm" variant="outline" aria-pressed={follow} onClick={()=>setFollow(v=>!v)}>{follow?<Pause aria-hidden="true"/>:<Play aria-hidden="true"/>}{follow?"暂停跟随":"跟随最新"}</Button>
        <Button type="button" size="sm" variant="outline" onClick={()=>{setFollow(true);latest()}}><ArrowDown aria-hidden="true"/>最新消息</Button>
      </div>}
    </div></footer>
  </section>;
}
