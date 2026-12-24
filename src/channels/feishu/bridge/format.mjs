import { t } from '../../shared/i18n.mjs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createStepCardDebugLog } from '../step-card-debug.mjs';

/** Safe user-facing text for bind/workspace failures (no raw messages). */
export function safeErrorText(error) {
  switch (error?.code) {
    case 'workspace-not-absolute':
      return t('工作区必须是绝对路径。');
    case 'workspace-not-found':
      return t('工作区路径不存在。');
    case 'workspace-not-directory':
      return t('工作区路径必须指向一个目录。');
    case 'workspace-bot-not-found':
      return t('机器人正在移除或已重新接入，无法操作原会话的工作区。');
    default:
      return t('操作失败，请稍后重试。');
  }
}

export function artifactFailureText(fileName, error) {
  const name = String(fileName ?? t('结果文件')).replace(/[\r\n]+/g, ' ').trim() || t('结果文件');
  switch (error?.code) {
    case 'artifact-permission-required':
      return t('结果文件「{name}」已生成，但机器人缺少飞书文件上传权限 im:resource。请私聊机器人执行 /repair 命令，或者在「IM机器人」设置页点击“补全权限”按钮并扫码。完成飞书要求的发布审批后重试。', { name });
    case 'artifact-too-large':
      return t('结果文件「{name}」超过飞书 30 MB 上限，未发送。', { name });
    case 'artifact-empty':
      return t('结果文件「{name}」为空，飞书不允许发送空文件。', { name });
    case 'artifact-changed':
    case 'artifact-invalid':
    case 'artifact-unavailable':
      return t('结果文件「{name}」暂时无法读取或准备发送，请确认文件仍可访问后重试。', { name });
    case 'artifact-rate-limited':
      return t('结果文件「{name}」暂时被飞书限流，未能发送，请稍后重试。', { name });
    case 'artifact-delivery-uncertain':
      return t('结果文件「{name}」发送结果未能确认，请先检查聊天内是否已收到，不要立即重试。', { name });
    default:
      return t('结果文件「{name}」已生成，但暂时未能发送，请稍后重试。', { name });
  }
}

export function answerTextForDelivery(answer, artifacts) {
  if (typeof answer === 'string' && answer.trim()) return answer;
  return artifacts.length > 0 ? t('结果文件已生成。') : answer;
}

/** Collapse a step push excerpt into one tidy line. */
export function stepPushLine(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

export const STEP_CARD_DEBUG_PATH = join(
  homedir(),
  '.dsh/integrations/dsh-feishu/step-card-debug.ndjson',
);

/** One NDJSON diagnostic line for process-card delivery (local debug). */
export const logStepCardDebug = createStepCardDebugLog(STEP_CARD_DEBUG_PATH, {
  enabled: process.env.DSH_FEISHU_STEP_CARD_DEBUG !== '0',
}).write;

export function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Accept SDK payload fields that may already be objects or JSON strings. */
export function callbackObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Normalize a single-select value without corrupting valid commas in an id/path. */
export function callbackSingleOption(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const selected = callbackSingleOption(entry);
      if (selected !== null) return selected;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    if ('value' in value) return callbackSingleOption(value.value);
    if ('option' in value) return callbackSingleOption(value.option);
    return null;
  }
  if (typeof value !== 'string') return null;
  const source = value.trim();
  if (!source) return null;
  if (source.startsWith('[') || source.startsWith('{') || source.startsWith('"')) {
    try {
      const parsed = JSON.parse(source);
      if (parsed !== value) return callbackSingleOption(parsed);
    } catch { /* plain value below */ }
  }
  return source;
}

/** Normalize multi-select values across current and legacy SDK shapes. */
export function callbackMultiOptionValues(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.flatMap((entry) => callbackMultiOptionValues(entry));
  if (value && typeof value === 'object') {
    if ('value' in value) return callbackMultiOptionValues(value.value);
    if ('option' in value) return callbackMultiOptionValues(value.option);
    return [];
  }
  if (typeof value !== 'string') return [];
  const source = value.trim();
  if (!source) return [];
  if (source.startsWith('[') || source.startsWith('{') || source.startsWith('"')) {
    try {
      const parsed = JSON.parse(source);
      if (parsed !== value) return callbackMultiOptionValues(parsed);
    } catch { /* plain value below */ }
  }
  return source.split(',').map((entry) => entry.trim()).filter(Boolean);
}
