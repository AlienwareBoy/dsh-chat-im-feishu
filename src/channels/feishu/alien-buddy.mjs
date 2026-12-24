import { chunkMarkdownText } from '../shared/markdown-chunks.mjs';
import { t } from '../shared/i18n.mjs';
import { isBotSender } from './message-utils.mjs';
import { cardLinks, sideLink } from './web-links.mjs';
import { previewLinks } from './cited-docs.mjs';

const OPEN_ID = /^ou_[A-Za-z0-9_-]{1,128}$/;

/**
 * Option A: always ping back whoever @'d this bot (user or bot).
 * Never infer from answer text, display names, or multiple candidates.
 */
export function resultRequester(event) {
  const id = typeof event?.sender?.sender_id?.open_id === 'string'
    ? event.sender.sender_id.open_id
    : '';
  if (!OPEN_ID.test(id)) return null;
  return {
    id,
    name: typeof event.sender.sender_name === 'string' ? event.sender.sender_name.trim() : '',
    type: isBotSender(event) ? 'bot' : 'user',
  };
}

/** Whole elapsed units; the completion time stays fixed during card updates. */
export function formatTaskDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return minutes ? `${hours}h${minutes}m` : `${hours}h`;
  return minutes ? `${minutes}m` : `${seconds}s`;
}

export function resultSummary(answer) {
  return String(answer ?? '');
}

function emphasize(text) {
  const lines = String(text).split('\n');
  const first = lines.findIndex((line) => line.trim());
  if (first >= 0 && lines[first].length < 240
    && !/^(?:[#>*`|]|\s*[-\d])/.test(lines[first])
    && !lines[first].includes('**') && !lines[first].includes('<at')) {
    lines[first] = `**${lines[first]}**`;
  }
  return lines.join('\n');
}

export function resultDetailPages(record) {
  return chunkMarkdownText([
    `**${t('问题')}**\n${record.question}`,
    `**${t('回答')}**\n${record.answer}`,
  ].join('\n\n'), 3500);
}

export function alienBuddyCard(record, { content, streaming = false, iconKey = null } = {}) {
  const pages = resultDetailPages(record);
  const detailPage = record.detailPage ?? 0;
  const body = content ?? (detailPage > 0
    ? pages[Math.min(detailPage, pages.length) - 1]
    : record.answer ?? record.summary ?? '');
  const recipient = record.recipient;
  const name = recipient?.name?.trim();
  const label = name && !OPEN_ID.test(name)
    ? `<font color="blue">@${name.replace(/[<>&*[\]`]/g, '')}</font>` : '';
  const durationText = Number.isFinite(record.durationMs) && record.durationMs >= 0
    ? formatTaskDuration(record.durationMs)
    : '';
  // Match Aiden Buddy: borderless text buttons + standard icons, pinned right.
  // Card JSON 2.0: type text|primary_text are documented; column width auto is documented.
  const action = (title, verb, iconToken) => ({
    tag: 'button',
    type: 'text',
    size: 'small',
    text: { tag: 'plain_text', content: title },
    icon: { tag: 'standard_icon', token: iconToken, color: 'grey' },
    behaviors: verb==='details' && record.detailUrl ? [{type:'open_url',pc_url:sideLink(record.detailUrl,record.domain),
      default_url:'https://applink.'+(record.domain==='lark'?'larksuite.com':'feishu.cn')+'/client/chat/open?openChatId='+encodeURIComponent(record.chatId)}]
      : [{ type: 'callback', value: { action: `result:${verb}:${record.id}` } }],
  });
  // header.icon custom_icon = title-bar scale (replaces ⚙️ 任务过程).
  const safeIconKey = typeof iconKey === 'string' && /^img_/.test(iconKey) ? iconKey : null;
  const icon = safeIconKey ? { icon: { tag: 'custom_icon', img_key: safeIconKey } } : {};
  const titleRow = {
    tag: 'column_set', flex_mode: 'none', horizontal_spacing: '0px',
    columns: [
      { tag: 'column', width: 'weighted', weight: 1, vertical_align: 'center',
        background_style: 'purple-50', padding: '8px 0px 8px 12px',
        elements: [{ tag: 'markdown', content: '<font color="purple">**Alien Buddy**</font>', ...icon }] },
      { tag: 'column', width: 'auto', vertical_align: 'center',
        background_style: 'purple-50', padding: '8px 12px 8px 0px',
        elements: [{ tag: 'markdown', content: durationText, text_align: 'right' }] },
    ],
  };
  const elements = [
    ...(durationText ? [titleRow] : []),
    ...(record.processElements ?? []),
    {
      tag: 'markdown',
      ...(streaming ? { element_id: 'stream_md' } : {}),
      content: streaming ? body
        : emphasize(previewLinks(body,record).replace(/<at\b[^>]*>(.*?)<\/at>/gs, (_, name) => name)),
    },
  ];
  if (!streaming) {
    const hint = [
      detailPage > 0 ? t('详情 {page}/{total}；再次点击继续，末页后收起。', { page: detailPage, total: pages.length }) : '',
      record.saved && !record.saved.id?.startsWith('card:') ? t('已沉淀') : record.saveError ? t('沉淀失败，可再次点击重试。') : '',
    ].filter(Boolean).join(' · ');
    if (hint) elements.push({ tag: 'markdown', content: hint, text_size: 'notation' });
    elements.push({ tag: 'hr' }, {
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: 'small',
      horizontal_align: 'right',
      columns: [
        // Left: requester @ (图2). Right: 沉淀 / 详情.
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          vertical_align: 'center',
          elements: !label && recipient?.type === 'user' && OPEN_ID.test(recipient.id)
            ? [{ tag: 'person', user_id: recipient.id, show_name: true, show_avatar: false }]
            : [{
            tag: 'markdown',
            content: label || ' ',
            text_size: 'notation',
          }],
        },
        {
          tag: 'column', width: 'auto', vertical_align: 'center',
          elements: [action(t('沉淀'), 'save', 'file-link-docx_outlined')],
        },
        {
          tag: 'column', width: 'auto', vertical_align: 'center',
          elements: [action(t('详情'), 'details', 'info_outlined')],
        },
      ],
    });
  }
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      summary: { content: 'Alien Buddy' },
      ...(streaming ? { streaming_mode: true } : {}),
    },
    ...(!durationText ? { header: {
      title: { tag: 'plain_text', content: 'Alien Buddy' },
      template: 'purple',
      ...icon,
    } } : {}),
    body: { elements: cardLinks(elements,record.domain) },
  };
}
