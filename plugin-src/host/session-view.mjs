import { randomBytes } from 'node:crypto';
import {readCitedDoc} from '../../src/channels/feishu/cited-docs.mjs';
import {homePath,renderHome} from '../../browser/home.mjs';
import {page,renderConversation,renderDocument} from '../../browser/pages.mjs';
import { HTML_PAGE_HEADERS } from './html-headers.mjs';
export {renderConversation};
const path='/alien-buddy/conversation';
// Credentials stay server-side. A per-browser nonce binds the one-time state to
// the WebView that began the flow. Tokens are discarded after identity lookup.
export const callbackPath = path + '/oauth/callback';
const nonce = () => randomBytes(32).toString('base64url');
const lifetime = 5 * 60000;
const cookieValue = (req,key) => (req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith(key+'='))?.slice(key.length+1);
const cookie = (key,value,seconds,origin) => key+'='+value+'; HttpOnly; SameSite=Lax; Path='+path+'; Max-Age='+seconds+(origin.startsWith('https:')?'; Secure':'');
function cache() {
  const map=new Map();
  const get=k=>{const v=map.get(k);if(v && v.until>Date.now())return v;map.delete(k);};
  return {get,remove:k=>map.delete(k),set(k,v){for(const key of map.keys())get(key);if(map.size>=1024)map.delete(map.keys().next().value);map.set(k,v);}};
}
export function installView(ctx, resolveBot, fetcher=fetch, relay, loadWorkbench=null) {
  let web;
  const pending=cache(), viewers=cache();
  const credsDomain=s=>s.domain==='lark'?'larksuite.com':'feishu.cn';
  const stop=ctx.inject?.(['webServer'], c=>{
    web=c.webServer;
    relay?.bindView?.(()=>localOrigin(web)).catch(()=>{});
    const handle=async(req,res)=>{
      const headers={...HTML_PAGE_HEADERS};
      const reply=(status,html)=>{res.writeHead(status,{...headers,'Content-Type':'text/html; charset=utf-8'});res.end(html);};
      const redirect=(location,cookies)=>{res.writeHead(303,{...headers,Location:location,'Set-Cookie':cookies});res.end();};
      try{
        const origin=localOrigin(web);
        if(!origin||req.headers.host!==new URL(origin).host||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress))return reply(403,page('仅可在运行 Harness 的本机访问。'));
        if(req.method!=='GET')return reply(405,page('不支持此请求。'));
        const url=new URL(req.url,origin),q=url.searchParams;
        if(url.pathname===homePath){
          const back=new URL(path,origin);
          for(const key of ['bot','round'])if(q.get(key))back.searchParams.set(key,q.get(key));
          const data=loadWorkbench?await loadWorkbench({botId:q.get('bot'),section:q.get('section'),file:q.get('file')}):{};
          if(back.searchParams.size===2)data.conversation=back.pathname+back.search+'#current';
          return reply(200,renderHome(data));
        }
        if(url.pathname===callbackPath){
          const state=q.get('state'), p=pending.get(state);
          if(!p || cookieValue(req,'alien_flow_'+state)!==p.browser)return reply(403,page('登录请求已过期，请重新点击原卡片的详情。'));
          pending.remove(state);
          if(q.has('error')||!q.get('code'))return reply(403,page('未完成飞书授权。请返回原卡片重试。'));
          const s=await resolveBot(p.bot);
          if(!s||s.appId!==p.appId)return reply(403,page('机器人配置已变化，请重新打开详情。'));
          const base='https://open.'+credsDomain(s)+'/open-apis/authen/';
          const secret=await s.secret();
          if(!secret)return reply(503,page('机器人凭据不可用。'));
          const tokenResponse=await fetcher(base+'v2/oauth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json'},body:JSON.stringify({grant_type:'authorization_code',code:q.get('code'),client_id:s.appId,client_secret:secret,redirect_uri:p.redirectUri})});
          const token=await tokenResponse.json();
          if(!tokenResponse.ok||token.code && token.code!==0||!token.access_token)return reply(403,page('飞书登录未完成。请核对应用的重定向 URL 后重试。'));
          const userResponse=await fetcher(base+'v1/user_info',{redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+token.access_token}});
          const user=await userResponse.json(),actor=user?.data?.open_id;
          if(!userResponse.ok||user.code!==0||typeof actor!=='string'||!actor.startsWith('ou_'))return reply(403,page('飞书未返回可验证的用户身份。'));
          const sid=nonce(),ttl=Math.min(3600,Math.max(1,Number(token.expires_in)||3600));
          viewers.set(sid,{actor,appId:s.appId,until:Date.now()+ttl*1000});
          const back=new URL(path,origin);back.searchParams.set('bot',p.bot);back.searchParams.set('round',p.round);back.hash='current';
          if(p.doc!==null){back.searchParams.set('doc',p.doc);back.hash='';}
          return redirect(back.href,[cookie('alien_view_'+s.appId,sid,ttl,origin),cookie('alien_flow_'+state,'',0,origin)]);
        }
        const bot=q.get('bot'),round=q.get('round'),s=bot&&await resolveBot(bot),record=s&&await s.store.get(round);
        if(!record?.sessionId||!record.messages?.length||s.state.sessionFor(record.key)!==record.sessionId)return reply(404,page('此记录不存在、已过期或会话已解绑。'));
        if(!s.appId)return reply(503,page('机器人未配置飞书登录。'));
        const viewer=viewers.get(cookieValue(req,'alien_view_'+s.appId));
        if(!viewer||viewer.appId!==s.appId){
          await s.prepareLogin?.();
          const state=nonce(),browser=nonce(), dest=new URL('https://accounts.'+credsDomain(s)+'/open-apis/authen/v1/authorize');
          const redirectUri=relay?await relay.reserve(state,origin):origin+callbackPath;
          pending.set(state,{browser,bot,round,doc:q.get('doc'),appId:s.appId,redirectUri,until:Date.now()+lifetime});
          dest.search=new URLSearchParams({response_type:'code',client_id:s.appId,redirect_uri:redirectUri,state}).toString();
          return redirect(dest.href,[cookie('alien_flow_'+state,browser,300,origin)]);
        }
        if(record.recipient?.id!==viewer.actor)return reply(403,page('当前飞书账号不是这轮问答的发起人。'));
        if(q.has('doc')){
          const doc=await readCitedDoc(record,q.get('doc'),record.docRoot||s.workspace);
          return doc?reply(200,renderDocument(doc,s.domain,url)):reply(404,page('这份文档不在可预览的工作区，或已经移动。'));
        }
        const rows=(await s.store.conversation(record)).filter(r=>r.recipient?.id===viewer.actor);
        return reply(200,renderConversation(rows,round,s.name,s.domain,homePath+'?'+new URLSearchParams({bot,round})));
      }catch{return reply(503,page('飞书登录或会话读取暂时不可用，请稍后重新打开原卡片。'));}
    };
    const clean=[homePath,path,callbackPath].map(p=>web.register({kind:'exact',path:p,handler:handle}));
    return ()=>{web=undefined;relay?.close();for(const f of clean)f();};
  });
  return {url(bot,id){const origin=relay?.origin||localOrigin(web);if(!origin)return null;const u=new URL(path,origin);u.searchParams.set('bot',bot);u.searchParams.set('round',id);u.hash='current';return u.href;},close(){if(typeof stop==='function')stop();else stop?.dispose?.();}};
}
function localOrigin(web){try{const u=new URL(web.getOrigin());return ['localhost','127.0.0.1','[::1]'].includes(u.hostname)?u.origin:null;}catch{return null;}}
