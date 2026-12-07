import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, FileText, FolderOpen, Layers, Plug, Settings2, Variable, type LucideIcon } from "lucide-react";
import { Field, Refresh, ReadFailure, useRead } from "@/components/resource-view";

type State="ready"|"missing"|"error";
type Scope="global"|"project";
type Config={state:State;model:string|null;modelProvider:string|null;reasoning:string|null;approval:string|null;sandbox:string|null};
type ScopeData={config:Config;agents:State;skills:{state:State;items:{name:string;state:State}[]}};
type Mcp={name:string;scope:Scope;source:string;status:string;transport:string;enabled:boolean|null};
type Overview={name:string;desc:string;createdAt:string;provider:string|null;providerState:string;runtime:{state:State;version:string|null};global:ScopeData;project:ScopeData;mcp:Record<Scope,{state:State;items:Mcp[]}>;env:{state:State;items:{name:string;source:string;state:string}[]}};
type View={kind:"overview"}|{kind:"config"|"agents"|"skills";scope:Scope}|{kind:"skill";scope:Scope;name:string}|{kind:"mcp"|"env"};
const states={ready:"已配置",missing:"未配置",error:"读取异常"} as const;
const scopeLabels={global:"全局配置",project:"项目配置"} as const;
const envSource:Record<string,string>={global:"全局继承",override:"实验覆盖",local:"实验新增",removed:"取消继承"};
const envStatus:Record<string,string>={configured:"已配置",empty:"空字符串",blank:"仅空白",removed:"未注入"};
const mcpStatus:Record<string,string>={consistent:"配置一致",changed:"配置已变化",unknown:"无法确认",local:"实验专属",missing:"当前配置缺失"};
const providerStatus:Record<string,string>={consistent:"配置一致",changed:"配置已变化",unknown:"无法确认",unselected:"未关联共享认证"};
const paths={global:{config:".codex/config.toml",agents:".codex/AGENTS.md",skills:".agents/skills/"},project:{config:"project/.codex/config.toml",agents:"project/AGENTS.md",skills:"project/.agents/skills/"}};
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const isState=(v:unknown):v is State=>typeof v==="string"&&Object.hasOwn(states,v);
const nullable=(v:unknown)=>v===null||typeof v==="string";
function scopeValid(v:unknown){return obj(v)&&obj(v.config)&&isState(v.config.state)&&["model","modelProvider","reasoning","approval","sandbox"].every(k=>nullable((v.config as Record<string,unknown>)[k]))&&isState(v.agents)&&obj(v.skills)&&isState(v.skills.state)&&Array.isArray(v.skills.items)&&v.skills.items.every(s=>obj(s)&&typeof s.name==="string"&&isState(s.state));}
function isOverview(v:unknown):v is Overview{
  return obj(v)&&typeof v.name==="string"&&typeof v.desc==="string"&&typeof v.createdAt==="string"&&nullable(v.provider)&&typeof v.providerState==="string"&&obj(v.runtime)&&isState(v.runtime.state)&&nullable(v.runtime.version)&&scopeValid(v.global)&&scopeValid(v.project)&&obj(v.mcp)&&["global","project"].every(k=>{
    const g=(v.mcp as Record<string,unknown>)[k];return obj(g)&&isState(g.state)&&Array.isArray(g.items)&&g.items.every(m=>obj(m)&&typeof m.name==="string"&&typeof m.source==="string"&&typeof m.status==="string"&&typeof m.transport==="string"&&(m.enabled===null||typeof m.enabled==="boolean"));
  })&&obj(v.env)&&isState(v.env.state)&&Array.isArray(v.env.items)&&v.env.items.every(e=>obj(e)&&typeof e.name==="string"&&typeof e.source==="string"&&typeof e.state==="string");
}
function isText(v:unknown):v is {relative:string;text:string}{return obj(v)&&typeof v.relative==="string"&&typeof v.text==="string";}
function Row({label,icon:Icon,status,onClick}:{label:string;icon:LucideIcon;status:string;onClick:()=>void}){
  return <button type="button" className="auth-row workspace-row" onClick={onClick}><Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true"/><span className="auth-row-title"><strong>{label}</strong></span><span className="auth-status">{status}</span><ChevronRight className="auth-chevron" aria-hidden="true"/></button>;
}
function Group({title,description,children}:{title:string;description?:string;children:ReactNode}){
  return <section aria-label={title} className="mt-7"><h3 className="text-base font-semibold">{title}</h3>{description&&<p className="mt-1 text-xs text-muted-foreground">{description}</p>}<div className="mt-2">{children}</div></section>;
}
function Source({children}:{children:ReactNode}){return <div className="auth-source"><h3>配置来源</h3><code>{children}</code></div>;}
function Notice({state,empty}:{state:State;empty:string}){return <p className="auth-empty">{state==="error"?"配置读取异常，无法确认当前内容。":empty}</p>;}
function Instruction({name,scope,skill,revision,onRefresh}:{name:string;scope:Scope;skill?:string;revision:number;onRefresh:()=>void}){
  const url="/api/workspaces/"+encodeURIComponent(name)+"/instructions/"+scope+(skill?"/skills/"+encodeURIComponent(skill):"/agents");
  const result=useRead(url,revision,isText);
  if(result.state==="loading")return <p className="auth-empty" role="status">正在读取指令文件…</p>;
  if(result.state==="error")return <ReadFailure message={result.missing?"该指令文件不存在。":"无法读取指令文件（不安全路径、非 UTF-8 文本或超过 256 KiB）。"} retry={onRefresh}/>;
  return <><p className="mt-4 break-all text-xs text-muted-foreground">{result.value.relative}</p><p className="auth-footnote">只读正文 · 文件可能包含敏感内容，请勿在指令文件中保存密钥。</p><pre className="workspace-reader mt-4 whitespace-pre-wrap rounded-md border border-border bg-muted p-4 text-sm leading-relaxed">{result.value.text||"（空文件）"}</pre></>;
}
export function WorkspaceDetail({name}:{name:string}){
  const [view,setView]=useState<View>({kind:"overview"});
  const [revision,setRevision]=useState(0);
  const [docRevision,setDocRevision]=useState(0);
  const result=useRead("/api/workspaces/"+encodeURIComponent(name),revision,isOverview);
  const scroll=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null),back=useRef<HTMLButtonElement>(null);
  const history=useRef<{view:View;top:number;index:number}[]>([]);
  const pending=useRef<{top:number;index:number}|null>(null);
  function go(next:View){
    const buttons=Array.from(scroll.current?.querySelectorAll("button")??[]);
    history.current.push({view,top:scroll.current?.scrollTop??0,index:buttons.indexOf(document.activeElement as HTMLButtonElement)});
    pending.current={top:0,index:-1};setView(next);
  }
  function goBack(){
    const previous=history.current.pop();pending.current={top:previous?.top??0,index:previous?.index??-1};setView(previous?.view??{kind:"overview"});
  }
  useLayoutEffect(()=>{
    const restore=pending.current;pending.current=null;
    if(restore&&scroll.current){scroll.current.scrollTop=restore.top;const target=restore.index>=0?scroll.current.querySelectorAll("button")[restore.index]:null;(target??(view.kind==="overview"?heading.current:back.current))?.focus({preventScroll:true});}
  },[view]);
  const reload=()=>{setRevision(n=>n+1);setDocRevision(n=>n+1)};
  const data=result.state==="ready"?result.value:null;
  const scope="scope" in view?view.scope:null, scoped=scope&&data?data[scope]:null;
  const title=view.kind==="overview"?name:view.kind==="config"?"config.toml":view.kind==="agents"?"AGENTS.md":view.kind==="skills"?"Skills":view.kind==="skill"?"SKILL.md":view.kind==="mcp"?"MCP 服务":"环境变量";
  return <div className="auth-scroll" ref={scroll}><section className="auth-page workspace-page" aria-label="实验环境详情">
    {view.kind!=="overview"&&<button type="button" ref={back} className="auth-back" onClick={goBack}><ArrowLeft aria-hidden="true"/>{view.kind==="skill"?"Skills":name}</button>}
    <header className="auth-header"><div><h2 ref={heading} tabIndex={-1}>{title}</h2><p>{view.kind==="overview"?(data?.desc??"实验环境"):view.kind==="skill"?scopeLabels[view.scope]+" · "+view.name:scope?scopeLabels[scope]:name}</p>{view.kind==="overview"&&data&&<p className="text-xs text-muted-foreground">创建于 {new Date(data.createdAt).toLocaleString("zh-CN",{hour12:false})}</p>}</div><Refresh onClick={reload} loading={result.state==="loading"}/></header>
    {result.state==="loading"&&<p className="auth-empty" role="status">正在读取实验…</p>}
    {result.state==="error"&&<ReadFailure message={result.missing?"实验环境不存在。":"实验环境读取失败。"} retry={reload}/>}
    {data&&view.kind==="overview"&&<>
      <Group title="基本配置"><dl className="auth-fields">
        <Field label="模型认证">{data.provider??"未关联"}{data.provider&&<small>{providerStatus[data.providerState]??"无法确认"}</small>}</Field>
        <Field label="配置模型">{data.global.config.state==="error"?"读取异常":data.global.config.model??"未指定"}{data.project.config.model&&<small>项目配置：{data.project.config.model}</small>}</Field>
        <Field label="推理强度">{data.global.config.state==="error"?"读取异常":data.global.config.reasoning??"未指定"}{data.project.config.reasoning&&<small>项目配置：{data.project.config.reasoning}</small>}</Field>
        <Field label="Codex 版本记录">{data.runtime.version??(data.runtime.state==="error"?"读取异常":"无本地记录")}<small>未运行验证</small></Field>
      </dl></Group>
      {(["global","project"] as const).map(s=><Group key={s} title={scopeLabels[s]} description={s==="global"?"实验独立的用户级环境":"实验内的项目工作目录"}>
        <Row label="config.toml" icon={Settings2} status={states[data[s].config.state]} onClick={()=>go({kind:"config",scope:s})}/>
        <Row label="AGENTS.md" icon={FileText} status={data[s].agents==="ready"?"文件存在":states[data[s].agents]} onClick={()=>go({kind:"agents",scope:s})}/>
        <Row label="Skills" icon={Layers} status={data[s].skills.state==="ready"?data[s].skills.items.filter(i=>i.state==="ready").length+" 个技能":states[data[s].skills.state]} onClick={()=>go({kind:"skills",scope:s})}/>
      </Group>)}
      <Group title="实验资源"><Row label="MCP 服务" icon={Plug} status={Object.values(data.mcp).some(s=>s.state==="error")?"部分无法读取":Object.values(data.mcp).flatMap(s=>s.items).filter(m=>m.status!=="missing").length+" 条配置"} onClick={()=>go({kind:"mcp"})}/><Row label="环境变量" icon={Variable} status={data.env.state==="ready"?data.env.items.length+" 项变量":"读取异常"} onClick={()=>go({kind:"env"})}/></Group>
      <p className="auth-footnote">当前文件配置，不代表历史会话使用的配置，也不推断实际运行状态。</p>
    </>}
    {data&&scoped&&scope&&view.kind==="config"&&<>
      {scoped.config.state==="ready"?<dl className="auth-fields">{([["模型",scoped.config.model],["模型供应商",scoped.config.modelProvider],["推理强度",scoped.config.reasoning],["审批策略",scoped.config.approval],["沙箱模式",scoped.config.sandbox]] as const).map(([label,value])=><Field key={label} label={label}>{value??"未指定或未识别"}</Field>)}</dl>:<Notice state={scoped.config.state} empty="未发现该级 config.toml。"/>}
      <Source>{paths[scope].config}</Source><p className="auth-footnote">仅显示配置摘要；未解析运行时覆盖、项目可信状态或会话参数，不展示原始 TOML。</p>
    </>}
    {data&&scope&&view.kind==="agents"&&<Instruction name={name} scope={scope} revision={docRevision} onRefresh={()=>setDocRevision(n=>n+1)}/>}
    {data&&scoped&&scope&&view.kind==="skills"&&<>
      {scoped.skills.state==="error"&&<p className="auth-footnote">部分技能无法确认，请检查目录或刷新。</p>}
      {scoped.skills.items.length===0?<Notice state={scoped.skills.state} empty="暂无技能"/>:scoped.skills.items.map(skill=><Row key={skill.name} label={skill.name} icon={FolderOpen} status={skill.state==="ready"?"SKILL.md":states[skill.state]} onClick={()=>go({kind:"skill",scope,name:skill.name})}/>)}
      <Source>{paths[scope].skills}</Source>
    </>}
    {data&&view.kind==="skill"&&<Instruction name={name} scope={view.scope} skill={view.name} revision={docRevision} onRefresh={()=>setDocRevision(n=>n+1)}/>}
    {data&&view.kind==="mcp"&&<>
      {(["global","project"] as const).map(s=><Group key={s} title={scopeLabels[s]}>{data.mcp[s].items.length===0?<Notice state={data.mcp[s].state} empty="暂无 MCP 配置"/>:data.mcp[s].items.map(m=><div className="auth-field" key={m.name}><div className="min-w-0 break-all"><strong className="font-medium">{m.name}</strong><p className="text-xs text-muted-foreground mt-1">{m.source==="shared"?"共享 MCP":"实验专属"} · {m.transport==="http"?"HTTP":m.transport==="stdio"?"STDIO":"未确认"}</p></div><div className="text-right"><span className="auth-status">{mcpStatus[m.status]??"无法确认"}</span>{m.enabled===false&&<p className="text-xs text-muted-foreground">已禁用</p>}</div></div>)}</Group>)}
      <p className="auth-footnote">按当前文件及关联资源比较；不证明已加载、已连接或有效认证。</p>
    </>}
    {data&&view.kind==="env"&&<>
      {data.env.state!=="ready"||data.env.items.length===0?<Notice state={data.env.state} empty="暂无环境变量"/>:data.env.items.map(e=><div key={e.name} className="auth-field"><div className="min-w-0 break-all"><code>{e.name}</code><p className="mt-1 text-xs text-muted-foreground">{envSource[e.source]??"未知来源"}</p></div><div className="text-right"><span className="auth-status">{envStatus[e.state]??"未知"}</span></div></div>)}
      <Source>全局 env.json · 实验 env.json</Source><p className="auth-footnote">实验级变量优先，null 取消继承。仅显示当前合并结果，不展示值。</p>
    </>}
  </section></div>;
}
