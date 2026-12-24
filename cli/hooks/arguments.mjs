import { fail } from '../catalog.mjs';
export function parseFlags(argv) {
  if (argv.length === 2 && argv[0] === '--json') {
    try {
      return JSON.parse(argv[1]);
    } catch {
      fail('INVALID_JSON');
    }
  }
  const args = Object.create(null);
  for (let i = 0; i < argv.length; i += 2) {
    const match = /^--([a-z][a-z0-9-]*)$/.exec(argv[i]);
    if (!match || argv[i + 1] === undefined || Object.hasOwn(args, match[1]))
      fail('INVALID_ARGUMENT');
    args[match[1]] = argv[i + 1];
  }
  return args;
}
