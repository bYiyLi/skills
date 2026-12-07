const fs=require("node:fs");
const path=require("node:path");
const args=process.argv.slice(2);
const config=JSON.parse(fs.readFileSync(path.join(__dirname,"mock.json"),"utf8"));
if(args[0]==="view"){
  if(config.queryFail)process.exit(1);
  console.log(JSON.stringify(config.latest));process.exit(0);
}
if(args[0]==="install"){
  if(config.installFail)process.exit(1);
  const dest=args[args.indexOf("--prefix")+1], version=args.at(-1).split("@").at(-1);
  const pkg=path.join(dest,"node_modules/@openai/codex");
  fs.mkdirSync(path.join(pkg,"bin"),{recursive:true});
  fs.writeFileSync(path.join(pkg,"package.json"),JSON.stringify({type:"module",version,bin:{codex:"bin/codex.js"}}));
  fs.copyFileSync(path.join(__dirname,"codex.js"),path.join(pkg,"bin/codex.js"));
  process.exit(0);
}
process.exit(1);
