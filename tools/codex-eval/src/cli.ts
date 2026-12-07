#!/usr/bin/env node
import { Command,CommanderError } from "commander";
import { rootPath } from "./lib/paths.js";
import { EvalError } from "./lib/errors.js";
import { init,list,info } from "./commands/workspace.js";
import { execute } from "./commands/codex.js";
import { sessions } from "./commands/sessions.js";
import { providerList,providerAuth,mcpAction } from "./commands/resources.js";
const json=(v:unknown):void=>{process.stdout.write(JSON.stringify(v,null,2)+"\n");};
const root=rootPath(),argv=process.argv.slice(2);
const program=new Command().name("codex-eval").description("Manage independent Codex experiments").version("0.1.0").exitOverride().configureOutput({writeErr:()=>{}});
program.command("init").argument("<name>").requiredOption("--desc <description>").option("--provider <name>").option("--mcp <names>").action(async(name,opts)=>json(await init(root,name,opts.desc,opts.provider??null,opts.mcp===undefined?[]:opts.mcp.split(","))));
program.command("list").action(async()=>json(await list(root)));
program.command("info").argument("<name>").action(async name=>json(await info(root,name)));
program.command("sessions").argument("<name>").action(async name=>json(await sessions(root,name)));
program.command("codex").argument("<name>").argument("[args...]").allowUnknownOption().description("Pass all arguments to native Codex");
program.command("web").description("Open the local read-only Web viewer").option("--port <port>","Local HTTP port","3210").action(async opts=>{const {startWeb}=await import("./server/index.js");await startWeb(opts.port);});
const provider=program.command("provider");
provider.command("list").option("--json").action(async()=>json(await providerList(root)));
for(const action of ["login","status","logout"] as const)provider.command(action).argument("<name>").argument("[args...]").allowUnknownOption().action(async(name,args)=>{process.exitCode=await providerAuth(root,name,action,args);});
const mcp=program.command("mcp");
mcp.command("list").option("--json").action(async()=>json(await mcpAction(root,"list")));
mcp.command("get").argument("<name>").option("--json").action(async name=>json(await mcpAction(root,"get",name)));
mcp.command("logout").argument("<name>").action(async name=>json(await mcpAction(root,"logout",name)));
mcp.command("login").argument("<name>").argument("[args...]").allowUnknownOption().action(async(name,args)=>{process.exitCode=Number(await mcpAction(root,"login",name,args));});
try{
  // The native command gets the original token sequence, not Commander's interpretation.
  if(argv[0]==="codex"&&argv[1]&&argv[1]!=="--help"&&argv[1]!=="-h"){
    process.exitCode=await execute(root,argv[1],argv.slice(2));
  }else await program.parseAsync(argv,{from:"user"});
}catch(e){
  if(e instanceof CommanderError&&(e.code==="commander.helpDisplayed"||e.code==="commander.version")){}
  else{
    const error=e instanceof EvalError?{code:e.code,message:e.message}:e instanceof CommanderError?{code:"INVALID_ARGUMENT",message:"Invalid CLI arguments; see --help."}:{code:"INTERNAL_ERROR",message:"Managed operation failed. Check configuration, filesystem and retained recovery records."};
    if(argv[0]==="codex")process.stderr.write("codex-eval: "+JSON.stringify({error})+"\n");else json({error});
    process.exitCode=1;
  }
}
