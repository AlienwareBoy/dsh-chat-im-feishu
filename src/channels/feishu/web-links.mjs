// Transform only navigable destinations. Preserve code, app links and SDK authorization flows.
export function sideLink(raw, domain = 'feishu') {
  let url;
  try { url = new URL(raw); } catch { return raw; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
      /^(applink|accounts)\.(feishu\.cn|larksuite\.com)$/.test(url.hostname) ||
      (/^open\.(feishu\.cn|larksuite\.com)$/.test(url.hostname) &&
       /\/(auth|launcher|oauth)(\/|$)/.test(url.pathname))) return raw;
  return 'https://applink.' + (domain === 'lark' ? 'larksuite.com' : 'feishu.cn') +
    '/client/web_url/open?mode=sidebar-semi&url=' + encodeURIComponent(url.href);
}
export function webText(text, domain, markdown = false) {
  if (typeof text !== 'string' || !text.includes('http')) return text;
  return text.replace(/~~~[\s\S]*?(?:~~~|$)|\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60|!?\[[^\]\n]*\]\(<?(https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))+)>?\)|https?:\/\/[^\s<>\x60"'，。；、！？（）【】]+/gu,
    (match, dest) => {
      if (/^[~\x60!]/.test(match)) return match;
      if (dest) return match.slice(0,match.indexOf('](')+2)+sideLink(dest,domain)+')';
      const raw = match.replace(/[.,;:!?)\]]+$/, '');
      const wrapped = sideLink(raw, domain);
      if (wrapped === raw) return match;
      return (markdown ? '[' + raw.replace(/[[\]]/g,'') + '](' + wrapped + ')' : wrapped) + match.slice(raw.length);
    });
}
export function cardLinks(value, domain) {
  if (Array.isArray(value)) return value.map(v => cardLinks(v, domain));
  if (!value || typeof value !== 'object') return value;
  const out = { ...value };
  for (const [key, child] of Object.entries(value)) {
    if (key === 'value' && value.type === 'callback') continue;
    if (typeof child === 'object') out[key] = cardLinks(child, domain);
    else if ((['url','default_url','pc_url','android_url','ios_url','href'].includes(key)) && typeof child === 'string')
      out[key] = sideLink(child, domain);
    else if ((key === 'content' && ['markdown','lark_md'].includes(value.tag)) || (value.tag === 'md' && key === 'text'))
      out[key] = webText(child, domain, true);
  }
  return out;
}
