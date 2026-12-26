import {packager} from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';

const here=import.meta.dirname;
const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'devices-build-'));
const dir=path.join(workspace,'app');
const output=path.resolve(process.argv[2]||'dist');
const mac=process.platform==='darwin';
const name='Codex Devices';
fs.mkdirSync(path.join(dir,'gui'),{recursive:true});
fs.mkdirSync(path.join(dir,'desktop'));
const metadata=JSON.parse(fs.readFileSync(path.join(here,'package.json')));
delete metadata.devDependencies;
fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({...metadata,main:'gui/main.mjs'}));
for(const [folder,files] of [
  ['gui',['index.html','window.js','fleet.mjs','fleet.js','management.js','collaboration.js','agent-worker.mjs','workbuddy.mjs','acp.mjs','style.css','preload.cjs','main.mjs','model.mjs','link.mjs','ego.mjs','ego-runner.mjs','icon.png','menuTemplate.png']],
  ['desktop',['frames.mjs','render.mjs','render-schema.mjs','apps.mjs','files.mjs','schema.mjs','session.mjs','tunnel.mjs','mac.js','windows.ps1']]
])for(const file of files)fs.copyFileSync(path.join(here,'..',folder,file),path.join(dir,folder,file));
const [result]=await packager({
  name,dir,out:output,platform:process.platform,arch:'x64',electronVersion:'45.8.2',
  appBundleId:'com.codexdevices.desktop',appVersion:metadata.version,prune:false,asar:false,
  extraResource:[path.join(here,'..','extension'),path.join(here,'..','LICENSE')],
  icon:mac?path.join(here,'icon.icns'):undefined,
  extendInfo:{NSAppleEventsUsageDescription:'按你为每个应用设置的逐次确认或始终允许权限操作。',NSHighResolutionCapable:true},
  overwrite:false
});
if(mac) {
  const bundle=path.join(result,name+'.app');
  execFileSync('codesign',['--force','--deep','--sign','-',bundle],{stdio:'inherit'});
  execFileSync('codesign',['--verify','--deep','--strict',bundle],{stdio:'inherit'});
  execFileSync('ditto',['-c','-k','--keepParent',bundle,path.join(output,'Codex-Devices-Mac-Intel.zip')]);
}
console.log(result);
