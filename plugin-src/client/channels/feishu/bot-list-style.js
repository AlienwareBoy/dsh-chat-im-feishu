import {repositoryStyle} from './repository-style.js';
export const botListStyle = `
${repositoryStyle}
.bxf-connectNote { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary, #71767d); }
.bxf-createStatus { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 9px 12px; border: 1px solid var(--dsw-alias-border-l2,#88968b66); border-radius: 10px; }
.bxf-createStatus [role=status] { flex: 1; font-weight: 500; }
.bxf-createStatus a { color: inherit; text-underline-offset: 3px; }
.dim-panel .bxf-botList.dim-botList {
  gap: 0; border: 1px solid var(--dsw-alias-border-l2, #88968b66);
  border-radius: 12px; background: var(--dsw-alias-bg-layer-1, Canvas);
}
.dim-panel .bxf-botList > li + li { border-top: 1px solid var(--dsw-alias-border-l2, #88968b55); }
.dim-panel .bxf-botList .dim-botCard { background: transparent; border: 0; border-radius: 0; box-shadow: none; }
.dim-panel .bxf-botList .dim-botCardBody { padding: 8px 12px; }
.dim-panel .bxf-botList .dim-botCardTop, .dim-panel .bxf-botList .dim-botCardTools { align-items: center; }
.dim-panel .bxf-botList .dim-botIdentity { gap: 10px; }
.dim-panel .bxf-botList .dim-botAvatar { width: 32px; height: 32px; border: 0; border-radius: 8px;
  background: color-mix(in srgb,currentColor 8%,transparent); font-size: 15px; }
.dim-panel .bxf-botList .dim-botAvatar img { width: 100%; height: 100%; object-fit: cover; }
.dim-panel .bxf-botList .dim-accountSettingsToggle { width: 32px; background: transparent; color: inherit; }
.dim-panel .bxf-botList .dim-accountSettingsToggle svg:not(.dim-collapsibleChevron) { display: none; }
.dim-panel .bxf-botList .dim-collapsibleHead:hover { background: var(--dsw-alias-interactive-bg-hover, rgb(128 128 128 / 8%)); }
@media (hover:hover) {
  .bxf-botList .dim-aliasEdit { opacity: 0; }
  .bxf-botList .dim-collapsibleHead:is(:hover,:focus-within) .dim-aliasEdit { opacity: 1; }
}
`;
