// Feishu-only settings entry. The multi-channel upstream UI lived here; keep
// this path as a stable re-export for any leftover local imports.
export {
  name,
  inject,
  apply,
} from './feishu-entry.js';
