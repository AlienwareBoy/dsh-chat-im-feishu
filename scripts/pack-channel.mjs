import {execFileSync} from 'node:child_process';
import {constants} from 'node:fs';
import {mkdtemp,readFile,writeFile,rm,cp,copyFile,mkdir,readdir,symlink} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir,tmpdir} from 'node:os';
import semver from 'semver';

// Stage both the manifest and builds: the settings UI and updater embed the version.
const root=fileURLToPath(new URL('..',import.meta.url)),[channel,dest]=process.argv.slice(2);
if(!['beta','stable'].includes(channel))throw Error('请选择 beta 或 stable');
const out=resolve(dest??join(homedir(),'.dsh/vendor')),pkg=JSON.parse(await readFile(join(root,'package.json')));
if(!semver.valid(pkg.version)||semver.prerelease(pkg.version))throw Error('源码清单应保存正式版本号');
await mkdir(out,{recursive:true});
const prefix=pkg.name.replace(/^@/,'').replace('/','-')+'-';
if(channel==='beta'){
  const base=semver.inc(pkg.version,'patch')+'-beta.';
  const nums=(await readdir(out)).filter(s=>s.startsWith(prefix+base)&&s.endsWith('.tgz'))
    .map(s=>s.slice((prefix+base).length,-4)).filter(n=>/^\d+$/.test(n)).map(Number);
  pkg.version=base+(Math.max(0,...nums)+1);
  pkg.publishConfig={...pkg.publishConfig,tag:'beta'};
}
const filename=prefix+pkg.version+'.tgz';
if((await readdir(out)).includes(filename))throw Error('该版本的包已存在，不覆盖：'+filename);
const stage=await mkdtemp(join(tmpdir(),'dsh-feishu-pack-'));
try{
  const npm=(args,cwd)=>execFileSync('npm',args,{cwd,encoding:'utf8',maxBuffer:8*1024*1024});
  const [list]=JSON.parse(npm(['pack','--ignore-scripts','--dry-run','--json'],root));
  for(const f of list.files){
    const destFile=join(stage,f.path);
    await mkdir(dirname(destFile),{recursive:true});await copyFile(join(root,f.path),destFile);
  }
  for(const part of ['plugin-src','src'])await cp(join(root,part),join(stage,part),{recursive:true});
  await symlink(join(root,'node_modules'),join(stage,'node_modules'),'dir');
  await writeFile(join(stage,'package.json'),JSON.stringify(pkg,null,2)+'\n');
  npm(['run','build'],stage);
  const [archive]=JSON.parse(npm(['pack','--ignore-scripts','--json'],stage));
  if(archive.version!==pkg.version || archive.filename!==filename)throw Error('打包版本不一致');
  await copyFile(join(stage,filename),join(out,filename),constants.COPYFILE_EXCL);
  console.log(channel,pkg.version,join(out,filename));
}finally{await rm(stage,{recursive:true,force:true});}
