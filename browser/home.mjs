import { renderWorkbench } from '../app/shell.mjs';

export const homePath = '/alien-buddy';

export function renderHome(data = {}) {
  return renderWorkbench(data);
}
