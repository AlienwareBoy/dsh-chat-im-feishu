import MarkdownIt from 'markdown-it';
import {sideLink} from '../src/channels/feishu/web-links.mjs';

export const escape = text => String(text??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const parser=new MarkdownIt({html:false,linkify:true,breaks:true});
parser.disable('image');
parser.validateLink=href=>/^https?:\/\//i.test(href);
parser.renderer.rules.link_open=(tokens,i,options,env,self)=>{
  const token=tokens[i];token.attrSet('href',sideLink(token.attrGet('href'),env.domain));
  return self.renderToken(tokens,i,options);
};
parser.renderer.rules.table_open=()=>'<div class="table-scroll" tabindex="0" role="region" aria-label="表格"><table>';
parser.renderer.rules.table_close=()=>'</table></div>';
export const markdown=(source,domain)=>parser.render(source,{domain});
