import {realpath,open} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import {constants} from 'node:fs';
const pattern=/\[([^\]\n]+)\]\(<?((?:\.\/)?docs\/[\w./\p{L} -]+\.md)>?\)/gu;
export function citedDocs(text){
  return [...new Set(Array.from(text.matchAll(pattern),m=>m[2]).filter(p=>!p.split('/').some(s=>s==='..'||s.startsWith('.')&&s!=='.')))].slice(0,32);
}
export function previewLinks(text,record,detailUrl=record.detailUrl){
  if(!detailUrl)return text;
  const docs=citedDocs(record.answer||'');
  return text.replace(pattern,(all,label,p)=>{
    const i=docs.indexOf(p);if(i<0)return all;
    const u=new URL(detailUrl);u.hash='';u.searchParams.set('doc',String(i));return '['+label+']('+u.href+')';
  });
}
export async function readCitedDoc(record,index,workspace){
  if(!workspace||!/^\d{1,2}$/.test(index))return null;
  const p=citedDocs(record.answer||'')[Number(index)];if(!p)return null;
  try{
    const root=await realpath(workspace),file=resolve(root,p);
    if(!file.startsWith(resolve(root,'docs')+sep)||await realpath(file)!==file)return null;
    const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{const st=await f.stat();if(!st.isFile()||st.nlink!==1||st.size>512*1024)return null;
      return {title:p,body:await f.readFile('utf8')};}finally{await f.close();}
  }catch{return null;}
}
