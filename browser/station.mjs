import {escape} from './markdown.mjs';

export const stationCSS=`
.ab-bar{position:sticky;top:0;z-index:3;background-color:#101d24;background-image:radial-gradient(#415952 1px,transparent 1px);background-size:22px 22px;color:#f4f6ec;border-bottom:1px solid #587264}
.ab-bar .ab-nav{display:flex;align-items:center;gap:12px;justify-content:space-between;box-sizing:border-box;width:100%;max-width:1100px;height:60px;margin:auto;padding:0 clamp(14px,4vw,48px)}
.ab-nav .ab-logo{display:flex;align-items:center;gap:7px;white-space:nowrap;font:700 22px Georgia,serif;letter-spacing:-.04em;color:#f4f6ec;text-decoration:none}
.ab-logo span{color:#c2eaa5;font-size:26px}.ab-nav .ab-action{font:600 13px/1.2 system-ui,sans-serif;white-space:nowrap;padding:8px 13px;border:1px solid #799784;border-radius:20px;color:#d6f0c0;background:#1d3533;text-decoration:none}
.ab-nav a:hover,.ab-nav a:focus-visible{color:white;outline:2px solid #b8dd9e;outline-offset:3px}
`;
export function stationNav(home,landing=false){
  const href=escape(home);
  return '<div class="ab-bar"><nav class="ab-nav" aria-label="站点导航"><a class="ab-logo" href="'+href+'"><span aria-hidden="true">✧</span>Alien Buddy</a><a class="ab-action" href="'+(landing?'#reading':href)+'">'+(landing?'使用指南 ↓':'产品首页 ↗')+'</a></nav></div>';
}
