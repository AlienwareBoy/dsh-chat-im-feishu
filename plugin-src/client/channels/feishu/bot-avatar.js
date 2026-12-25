import * as React from 'react';
import { h } from '../../i18n.js';
import { avatarAddress } from '../../../../src/channels/feishu/bot-avatar.mjs';

export function BotAvatar({ bot }) {
  const [failed, setFailed] = React.useState(null);
  const src = avatarAddress(bot.avatarUrl);
  return src && src !== failed
    ? h('img', { src, alt: '', referrerPolicy: 'no-referrer', onError: () => setFailed(src) })
    : h('span', null, Array.from((bot.alias || bot.name || '机').trim())[0] || '机');
}
