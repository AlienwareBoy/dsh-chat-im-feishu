export const repositoryStyle = `
.bxf-repositoryField{min-width:0}
.bxf-repositoryField .rp-head{justify-content:flex-start}
.rp-head,.rp-trigger,.rp-row,.rp-row button,.rp-branch,.rp-search,.rp-footer{display:flex;align-items:center;gap:8px}
.rp-head small,.bxf-repositoryField>small,.rp-footer span,.rp-list small{color:var(--dsw-alias-label-secondary,#797d87);font-size:12px}
.rp-head small{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp-head button{margin-left:auto;font-size:16px;line-height:1;background:none;border:0;color:inherit;cursor:pointer}
.rp-trigger,.rp-pop{font:inherit;color:var(--dsw-alias-label-primary,CanvasText)}
.rp-trigger{justify-content:space-between;text-align:left}
.rp-trigger span,.rp-row button span,.rp-branch span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp-trigger i,.rp-row i{font-style:normal;opacity:.6}
.rp-pop{box-sizing:border-box;position:fixed;z-index:2147483000;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,#969ca355);border-radius:12px;background:var(--dsw-alias-bg-container,Canvas);box-shadow:0 10px 32px #10182724,0 2px 6px #10182712;font:13px/1.5 system-ui,sans-serif}
.rp-pop *{box-sizing:border-box}
.rp-columns{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);flex:1;min-height:0}
.rp-pane{min-width:0;min-height:0;display:flex;flex-direction:column;padding:12px 8px 6px;gap:7px}
.rp-pane+.rp-pane{border-left:1px solid var(--dsw-alias-border-l2,#969ca344)}
.rp-pane>b,.rp-search{margin:0 4px}
.rp-search{border:1px solid var(--dsw-alias-border-l2,#969ca355);border-radius:6px;padding:4px 7px;color:var(--dsw-alias-label-secondary,#797d87)}
.rp-search input{background:transparent;color:inherit;font:inherit;border:0;min-width:0;width:100%;outline:none}
.rp-search:focus-within,.rp-pop :focus-visible,.rp-trigger:focus-visible{outline:2px solid #6e89ef;outline-offset:-1px}
.rp-pop .rp-search input:focus-visible{outline:none;box-shadow:none}
.rp-pages{margin-top:auto;display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--dsw-alias-border-l2,#969ca344);font-size:12px;padding:4px}
.rp-pages button{font:inherit;font-size:16px;padding:0 8px;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer}
.rp-list{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.rp-list small{display:block;padding:5px}
.rp-row,.rp-branch{border-radius:5px;min-height:32px;padding:0 6px;gap:6px}
.rp-branch{cursor:pointer}
.rp-row:hover,.rp-branch:hover{background:#8c93a216}
.rp-row.rp-active{background:rgba(99,125,239,.13)}
.rp-row button,.rp-footer button,.rp-list>button{font:inherit;background:transparent;color:inherit;border:0;cursor:pointer}
.rp-row button{flex:1;min-width:0;align-self:stretch;justify-content:space-between;padding:0;text-align:left}
.rp-row input,.rp-branch input{margin:0;flex:none;accent-color:#5b73d7;width:15px;height:15px}
.rp-branch em{font-size:10px;font-style:normal;color:var(--dsw-alias-label-secondary,#797d87)}
.rp-footer{flex:none;justify-content:flex-end;border-top:1px solid var(--dsw-alias-border-l2,#969ca344);padding:8px 12px}
.rp-footer span{margin-right:auto}.rp-footer .rp-apply{background:#526ac8;color:white;border-radius:6px;padding:4px 14px}
.rp-error{padding:0 12px;color:#aa5139}.rp-pop button:disabled,.rp-trigger:disabled{opacity:.54;cursor:default}
@media(prefers-color-scheme:dark){.rp-pop{color-scheme:dark}}
`;
