import { execFileSync } from 'node:child_process';
import { catalog, fail } from '../catalog.mjs';
export function local(name) {
  if (name === 'command-map') return catalog;
  if (name === 'runtime-status')
    return {
      node: process.version,
      platform: process.platform,
      cwd: process.cwd(),
      profile: process.env.DSH_PROFILE ?? null,
      turnTicketPresent: Boolean(
        process.env.DSH_FEISHU_CLI_TICKET && process.env.DSH_FEISHU_CLI_SOCKET,
      ),
    };
  const git = (...args) =>
    execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    }).trimEnd();
  try {
    return {
      root: git('rev-parse', '--show-toplevel'),
      branch: git('branch', '--show-current') || null,
      commit: git('rev-parse', '--verify', 'HEAD'),
      dirty: Boolean(git('status', '--porcelain')),
    };
  } catch {
    fail('GIT_CONTEXT_UNAVAILABLE');
  }
}
