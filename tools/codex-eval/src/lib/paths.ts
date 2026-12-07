import os from "node:os";
import path from "node:path";
import * as fs from "node:fs/promises";
import { fail, isMissing } from "./errors.js";
import { managed } from "./files.js";
export const reserved = new Set(["bin","providers","mcp","env.json"]);
export function rootPath():string { return path.resolve(os.homedir(),".codex-eval"); }
export function validateName(name:string,workspace=false):string {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name)||name.endsWith(".")||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)|| (workspace && reserved.has(name.toLowerCase()))) fail("INVALID_NAME","Invalid or reserved name.");
  return name;
}
export async function entries(root:string,dir:string):Promise<string[]> {
  if(!await managed(root,dir,true)) return [];
  return fs.readdir(dir);
}
export async function checkName(root:string,dir:string,name:string):Promise<void>{
  if((await entries(root,dir)).some(n=>n.toLowerCase()===name.toLowerCase())) fail("WORKSPACE_ALREADY_EXISTS","Name already exists or differs only by case.");
}
export async function ensureRoot(root:string):Promise<void>{
  await fs.mkdir(root,{recursive:true,mode:0o700}); await managed(root,root);
}
export async function mkdir(root:string,dir:string):Promise<void>{
  await managed(root,dir,true);
  await fs.mkdir(dir,{recursive:true,mode:0o700}); await managed(root,dir);
}
export function inside(root:string,target:string):boolean{
  const r=path.relative(root,target);return r!== ".." && !r.startsWith(".."+path.sep)&&!path.isAbsolute(r);
}
