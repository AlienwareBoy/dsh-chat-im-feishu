const hosts = new Set(['accounts.feishu.cn', 'accounts.larksuite.com', 'open.feishu.cn', 'open.larksuite.com']);

export function officialLink(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && hosts.has(u.hostname) && !u.port && !u.username && !u.password)
      return u.href;
  } catch { /* invalid or absent */ }
  return undefined;
}
