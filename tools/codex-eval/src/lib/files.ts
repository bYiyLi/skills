import * as fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { fail, isMissing } from "./errors.js";

export async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; } catch (e) { if (isMissing(e)) return false; throw e; }
}
// Reject symlinks, junctions, and non-regular files before using managed paths.
export async function managed(root: string, target: string, optional = false): Promise<boolean> {
  const rel = path.relative(root, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) fail("PATH_ESCAPE", "Path escapes managed directory.");
  const parts = rel ? rel.split(path.sep) : [];
  let current = root;
  for (let i=0; i<=parts.length; i++) {
    try {
      const st = await fs.lstat(current);
      if (st.isSymbolicLink() || (!st.isDirectory() && (i < parts.length || !st.isFile()))) fail("UNSAFE_PATH", "Managed path contains a link or invalid file type.");
    } catch(e) { if (optional && isMissing(e)) return false; throw e; }
    if (i < parts.length) current = path.join(current, parts[i]);
  }
  return true;
}
export async function readBytes(root: string, file: string): Promise<Buffer | null> {
  if (!await managed(root,file,true)) return null;
  try { return await fs.readFile(file); } catch(e) { if(isMissing(e)) return null; throw e; }
}
export async function readJSON(root: string, file: string, missing: unknown = undefined): Promise<unknown> {
  const bytes = await readBytes(root,file);
  if (!bytes) return missing;
  try { return JSON.parse(bytes.toString("utf8")); } catch { fail("INVALID_JSON", "Invalid managed JSON: " + path.basename(file)); }
}
export async function atomic(root: string, file: string, value: string | Buffer): Promise<void> {
  await managed(root,path.dirname(file));
  await managed(root,file,true);
  const tmp = path.join(path.dirname(file), "." + path.basename(file) + "." + randomUUID() + ".tmp");
  const handle = await fs.open(tmp,"wx",0o600);
  try { await handle.writeFile(value); await handle.sync(); } finally { await handle.close(); }
  try { await fs.rename(tmp,file); } catch(e) { await fs.rm(tmp,{force:true}); throw e; }
}
export async function writeJSON(root: string,file: string,value: unknown): Promise<void> {
  await atomic(root,file,JSON.stringify(value,null,2)+"\n");
}
export async function removeFile(root:string,file:string):Promise<void> {
  if(await managed(root,file,true)) await fs.unlink(file);
}
export function digest(data: Buffer | null): string | null { return data === null ? null : createHash("sha256").update(data).digest("hex"); }
export function plain(value: unknown): value is Record<string,unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "["+value.map(canonical).join(",")+"]";
  if (plain(value)) return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
  return JSON.stringify(value);
}
