import { spawn } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";
import * as fs from "node:fs/promises";
import { fail } from "./errors.js";
export type Command = { executable:string; args:string[] };
export type Result = { code:number; stdout:string; stderr:string; signal:NodeJS.Signals|null };
export function baseEnv():NodeJS.ProcessEnv {
  const names = new Set(["PATH","PATHEXT","SYSTEMROOT","WINDIR","COMSPEC","TEMP","TMP","TMPDIR","LANG","LC_ALL","LC_CTYPE","TERM","COLORTERM","TERM_PROGRAM","NO_COLOR","FORCE_COLOR","TZ","NUMBER_OF_PROCESSORS","OS","PROCESSOR_ARCHITECTURE","SYSTEMDRIVE"]);
  const result:NodeJS.ProcessEnv={};
  for(const [k,v] of Object.entries(process.env)) if(names.has(k.toUpperCase()) && v!==undefined) result[k]=v;
  return result;
}
export function isolatedEnv(home:string,codexHome:string):NodeJS.ProcessEnv{
  return {...baseEnv(),HOME:home,USERPROFILE:home,CODEX_HOME:codexHome,XDG_CONFIG_HOME:path.join(home,".config"),XDG_DATA_HOME:path.join(home,".local","share"),XDG_CACHE_HOME:path.join(home,".cache"),APPDATA:path.join(home,"AppData","Roaming"),LOCALAPPDATA:path.join(home,"AppData","Local")};
}
export async function capture(command:Command,args:string[],cwd:string,env:NodeJS.ProcessEnv,timeout=120000):Promise<Result>{
  return new Promise((resolve,reject)=>{
    let stdout="",stderr="",overflow=false;
    const child=spawn(command.executable,[...command.args,...args],{cwd,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
    const timer=setTimeout(()=>child.kill(),timeout);
    child.stdout.on("data",b=>{if(stdout.length+b.length>4_000_000){overflow=true;child.kill();}else stdout+=b;});
    child.stderr.on("data",b=>{if(stderr.length+b.length>4_000_000){overflow=true;child.kill();}else stderr+=b;});
    child.once("error",e=>{clearTimeout(timer);reject(e);});
    child.once("close",(code,signal)=>{clearTimeout(timer);if(overflow)reject(new Error("Command output exceeded bound."));else resolve({code:code??128+(signal?constants.signals[signal]:0),signal,stdout,stderr});});
  });
}
export async function inherit(command:Command,args:string[],cwd:string,env:NodeJS.ProcessEnv,onStart?:(pid:number)=>Promise<void>):Promise<number>{
  const child=spawn(command.executable,[...command.args,...args],{cwd,env,stdio:"inherit",windowsHide:false});
  let started:Promise<void>=Promise.resolve();
  const signals:NodeJS.Signals[]=process.platform==="win32"?["SIGINT","SIGTERM"]:["SIGINT","SIGTERM","SIGHUP"];
  const handlers=signals.map(sig=>{const fn=()=>{if(process.platform==="win32"&&sig==="SIGINT")return;if(child.exitCode===null&&child.signalCode===null) child.kill(sig);};process.on(sig,fn);return [sig,fn] as const;});
  try{
    return await new Promise<number>((resolve,reject)=>{
      child.once("spawn",()=>{if(onStart&&child.pid)started=onStart(child.pid);started.catch(()=>child.kill());});
      child.once("error",reject);
      child.once("close",(code,signal)=>{started.then(()=>resolve(code??128+(signal?constants.signals[signal]:0)),reject);});
    });
  }finally{for(const [sig,fn] of handlers)process.off(sig,fn);}
}
export async function npmCommand():Promise<Command>{
  const candidates=[process.env.npm_execpath,path.join(path.dirname(process.execPath),"node_modules/npm/bin/npm-cli.js"),path.join(path.dirname(process.execPath),"../lib/node_modules/npm/bin/npm-cli.js")];
  for(const dir of (process.env.PATH??"").split(path.delimiter)){
    if(dir){candidates.push(path.join(dir,"npm"),path.join(dir,"node_modules/npm/bin/npm-cli.js"));}
  }
  for(const file of candidates){
    if(!file)continue;
    try{const real=await fs.realpath(file);if(path.basename(real)==="npm-cli.js")return {executable:process.execPath,args:[real]};}catch{}
  }
  fail("NPM_NOT_FOUND","Could not resolve npm-cli.js from the Node/npm installation.");
}
