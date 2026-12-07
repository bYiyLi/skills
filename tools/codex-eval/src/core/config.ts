import path from "node:path";
import { parse,stringify } from "smol-toml";
import { plain,readBytes,atomic,canonical } from "../lib/files.js";
import { fail } from "../lib/errors.js";
export type Config=Record<string,any>;
export async function readConfig(root:string,file:string,required=false):Promise<Config>{
  const bytes=await readBytes(root,file);
  if(!bytes){if(required)fail("CONFIG_NOT_FOUND","Required config.toml not found.");return {};}
  try{return parse(bytes.toString("utf8")) as Config;}catch{fail("INVALID_TOML","Invalid managed config.toml.");}
}
export function fileStores(c:Config):Config{
  return {...c,cli_auth_credentials_store:"file",mcp_oauth_credentials_store:"file"};
}
export async function writeConfig(root:string,file:string,c:Config){await atomic(root,file,stringify(c));}
export function mcpServers(c:Config):Record<string,Config>{
  const raw=c.mcp_servers??{};if(!plain(raw))fail("INVALID_CONFIG","mcp_servers must be a table.");
  for(const val of Object.values(raw))if(!plain(val))fail("INVALID_CONFIG","Invalid MCP server configuration.");
  return raw as Record<string,Config>;
}
export function identity(c:Config):string{
  return canonical({model_provider:c.model_provider??"openai",model_providers:c.model_providers??{},forced_login_method:c.forced_login_method??null,forced_chatgpt_workspace_id:c.forced_chatgpt_workspace_id??null,chatgpt_base_url:c.chatgpt_base_url??null});
}
export function assertFileStores(c:Config,required=true):void{
  for(const k of ["cli_auth_credentials_store","mcp_oauth_credentials_store"]){
    if((required||k in c)&&c[k]!=="file")fail("AUTH_STORE_CONFLICT","Managed Codex requires file-only credential stores.");
  }
  if(plain(c.profiles))for(const profile of Object.values(c.profiles))if(plain(profile)){
    for(const k of ["cli_auth_credentials_store","mcp_oauth_credentials_store"])if(k in profile&&profile[k]!=="file")fail("AUTH_STORE_CONFLICT","Profile overrides credential storage.");
  }
}
