export const REDIRECT_URI='http://127.0.0.1:38971/alien-buddy/conversation/oauth/callback';
export const APP_CONFIG_SCOPE='application:application:patch';
const running=new Map();
// No user-supplied target, URL, or patch body. The same operation is used on
// first bind, restart, and explicit repair; concurrent calls share one write.
export function ensureAppConfig(client,appId,domain='feishu'){
  if(!appId)throw new Error('Missing application ID');
  const key=JSON.stringify([domain,appId]);
  if(running.has(key))return running.get(key);
  const task=reconcile(client,appId,domain).finally(()=>running.delete(key));
  running.set(key,task);return task;
}
async function reconcile(client,appId,domain){
  const path={app_id:appId};
  const read=async()=>{
    try{
      const r=await client.application.v6.application.get({path,params:{lang:'zh_cn'}});
      return r?.code===0 && Array.isArray(r.data?.app?.redirect_urls)?r.data.app.redirect_urls:null;
    }catch{return null;}
  };
  if((await read())?.includes(REDIRECT_URI))return {status:'already_configured'};
  try{
    const r=await client.application.v7.applicationConfig.patch({path,data:{security:{add:{redirect_urls:[REDIRECT_URI]}}}});
    if(r?.code!==0)throw Object.assign(new Error(),{platform:r});
  }catch(e){
    const code=e.platform?.code??e.response?.data?.code;
    return {status:'not_applied',code:Number.isInteger(code)?code:null,
      ...(code===99991672||code===99991679?{requiredScope:APP_CONFIG_SCOPE}:{}),
      settings:'https://'+(domain==='lark'?'open.larksuite.com':'open.feishu.cn')+'/app/'+encodeURIComponent(appId)+'/auth'};
  }
  const urls=await read();
  return {status:urls===null?'accepted_unverified':urls.includes(REDIRECT_URI)?'verified':'not_yet_visible'};
}
