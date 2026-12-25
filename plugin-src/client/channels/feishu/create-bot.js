import { h } from '../../i18n.js';
import { officialLink } from '../../../../cli/hooks/official-link.mjs';

// A noopener window may return null even when it opens. Offer a normal link
// in that case; never launch a second tab automatically.
export function openConfirmation(value, open = (...args) => window.open(...args)) {
  const href = officialLink(value);
  if (!href) throw new Error('飞书没有返回有效的官方确认链接');
  try { return Boolean(open(href, '_blank', 'noopener,noreferrer')); }
  catch { return false; }
}

export function CreateBotStatus({ provision, onRetry, onCancel, onManual, busy }) {
  const { phase, expired, verificationUrl, opened } = provision;
  const pending = phase === 'qr' && !expired;
  const href = pending && officialLink(verificationUrl);
  const label = expired ? '确认链接已过期' : phase === 'creating' ? '正在获取飞书确认链接…'
    : phase === 'connecting' ? '已确认，正在连接机器人…' : '等待飞书确认';
  const button = (title, fn) => h('button', { type: 'button', className: 'bxf-button', 'data-size': 'small', disabled: busy, onClick: fn }, title);
  return h('div', { className: 'bxf-createStatus' },
    h('span', { role: 'status' }, label),
    expired ? button('重新接入', onRetry) : href && !opened
      ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, '重新打开') : null,
    phase === 'qr' && onManual ? button('改用应用凭据', onManual) : null,
    phase === 'qr' ? button('取消', onCancel) : null);
}
