import { chunkMarkdownText } from '../shared/markdown-chunks.mjs';
import { t } from '../shared/i18n.mjs';
import { isBotSender } from './message-utils.mjs';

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
    name: '',
    type: isBotSender(event) ? 'bot' : 'user',
  };
}

/**
 * Compact wall-clock for the Alien Buddy header tag: highest unit only.
 * e.g. 11s / 3m / 2h. Feishu text_tag_list is a title suffix (not absolute
 * right-align); keep the string short so the purple bar stays clean.
 */
export function formatTaskDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)}m`;
  return `${Math.floor(totalSeconds / 3600)}h`;
}

export function resultSummary(answer) {
  const text = String(answer ?? '').trim();
  if (text.length <= 1100) return text;
  const prefix = text.slice(0, 1050);
  // Avoid cutting a fenced code block into the summary.
  const fence = prefix.indexOf('```');
  const end = fence >= 0 ? fence : Math.max(prefix.lastIndexOf('\n\n'), 500);
  return `${prefix.slice(0, end).trim()}\n\n${t('完整内容见详情。')}`;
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
    : record.summary ?? resultSummary(record.answer));
  // Escape markdown metachars in the visible label; keep "_" so open_id
  // fallbacks stay readable until the verified display name arrives.
  const label = record.recipient
    ? `<font color="blue">@${String(record.recipient.name || record.recipient.id)
      .replace(/[<>&*[\]`]/g, '')}</font>` : '';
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
    behaviors: [{ type: 'callback', value: { action: `result:${verb}:${record.id}` } }],
  });
  // header.icon custom_icon = title-bar scale (replaces ⚙️ 任务过程).
  const safeIconKey = typeof iconKey === 'string' && /^img_/.test(iconKey) ? iconKey : null;
  const elements = [
    ...(record.processElements ?? []),
    {
      tag: 'markdown',
      ...(streaming ? { element_id: 'stream_md' } : {}),
      content: streaming ? body
        : emphasize(body.replace(/<at\b[^>]*>(.*?)<\/at>/gs, (_, name) => name)),
    },
  ];
  if (!streaming) {
    const hint = [
      detailPage > 0 ? t('详情 {page}/{total}；再次点击继续，末页后收起。', { page: detailPage, total: pages.length }) : '',
      record.saved ? t('已沉淀') : record.saveError ? t('沉淀失败，可再次点击重试。') : '',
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
          elements: [{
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
    header: {
      title: { tag: 'plain_text', content: 'Alien Buddy' },
      template: 'purple',
      ...(safeIconKey ? {
        icon: { tag: 'custom_icon', img_key: safeIconKey },
      } : {}),
      // Header suffix tag (Feishu places it after the title; short Ns/Nm/Nh).
      ...(durationText ? {
        text_tag_list: [{
          tag: 'text_tag',
          text: { tag: 'plain_text', content: durationText },
          color: 'neutral',
        }],
      } : {}),
    },
    body: { elements },
  };
}
