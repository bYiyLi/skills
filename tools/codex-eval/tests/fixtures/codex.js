import {fileURLToPath} from "node:url";
import fs from "node:fs";
import path from "node:path";
const args=process.argv.slice(2);
const here=path.dirname(fileURLToPath(import.meta.url));
const version=JSON.parse(fs.readFileSync(path.join(here,"../package.json"),"utf8")).version;
if(args[0]==="--version"){console.log("codex-cli "+version);process.exit(0);}
const home=process.env.CODEX_HOME;
if(args.includes("mcp")&&args.includes("list")){console.log(JSON.stringify([{name:"example",enabled:true,transport:{type:"streamable_http",url:"secret-url",http_headers:{Authorization:"SECRET"}},auth_status:"logged_in"}]));process.exit(0);}
if(args.includes("mcp")&&args.includes("get")){console.log(JSON.stringify({name:"example",enabled:true,transport:{type:"streamable_http",url:"secret-url"},auth_status:"logged_in"}));process.exit(0);}
if(args.includes("rotate")){
  const file=path.join(home,"auth.json");
  if(fs.existsSync(file)){const a=JSON.parse(fs.readFileSync(file));a.rotated=true;fs.writeFileSync(file,JSON.stringify(a));}
  const m=path.join(home,".credentials.json");
  if(fs.existsSync(m)){const c=JSON.parse(fs.readFileSync(m));for(const row of Object.values(c))row.access_token="rotated";fs.writeFileSync(m,JSON.stringify(c));}
}
if(args.includes("bad-auth"))fs.writeFileSync(path.join(home,"auth.json"),"invalid");
if(args.includes("unrelated")){
  const p=path.join(home,".credentials.json");
  const c=JSON.parse(fs.readFileSync(p));c.unrelated={server_name:"other",server_url:"https://other.invalid",client_id:"x",access_token:"x"};fs.writeFileSync(p,JSON.stringify(c));
}
if(args.includes("wait"))await new Promise(r=>setTimeout(r,500));
console.log(JSON.stringify({type:"mock",args,cwd:process.cwd(),home:process.env.HOME,codexHome:home,version,global:process.env.GLOBAL_ONLY??null,override:process.env.OVERRIDE??null,removed:process.env.REMOVED??null,hostSecret:process.env.HOST_SECRET??null}));
if(args.includes("stderr"))console.error("native-stderr");
process.exit(args.includes("exit7")?7:0);
