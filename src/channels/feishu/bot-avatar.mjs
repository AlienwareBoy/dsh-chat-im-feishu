// The verified bot identity is the only source for a remote avatar.
export function avatarAddress(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

export async function refreshBotAvatar({ config, verify, secret, store, changed }) {
  if (!store.updateAvatar || !config.botOpenId) return;
  try {
    const appSecret = await secret();
    if (!appSecret) return;
    const identity = await verify({ appId: config.appId, domain: config.domain, appSecret });
    const url = avatarAddress(identity.avatarUrl);
    if (identity.openId === config.botOpenId && url && url !== config.avatarUrl
        && await store.updateAvatar(config, url)) changed();
  } catch { /* Optional imagery never changes connection health. */ }
}
