import { bridgeSend } from './outbound.mjs';
import { t } from '../../shared/i18n.mjs';
import { strictSenderOpenId } from './history.mjs';
import { REPAIR_COMMAND, REPAIR_ACTIVE_STATES, REPAIR_AUTHORIZATION_STATES, REPAIR_TERMINAL_STATES } from './settings.mjs';
import { repairSnapshot, safeRepairUrl, abortableDelay } from './repair-validation.mjs';
import QRCode from '../../shared/qrcode.mjs';
import { nonEmptyString } from './format.mjs';

export async function bridgeHandleRepairCommand(bridgeCtx, event, commandText) {
  if (event?.message?.chat_type !== 'p2p') {
    await bridgeSend(bridgeCtx, event.message.chat_id, t('为避免授权链接暴露，请私聊机器人发送 /repair。'));
    return;
  }
  const actorOpenId = strictSenderOpenId(event);
  if (!actorOpenId) {
    await bridgeSend(bridgeCtx, event.message.chat_id, t('无法识别当前发送者，未发起修复。'));
    return;
  }
  if (!bridgeCtx.repair) {
    await bridgeSend(bridgeCtx, event.message.chat_id, t('当前 Host 版本暂不支持聊天内修复，请先更新插件。'));
    return;
  }

  const parsed = REPAIR_COMMAND.exec(commandText);
  if (!parsed) {
    await bridgeSend(bridgeCtx, event.message.chat_id, t('用法：/repair、/repair qr、/repair status、/repair cancel 或 /repair verify'));
    return;
  }
  const operation = parsed[1]?.toLowerCase() ?? 'start';
  const chatId = event.message.chat_id;
  if (operation === 'start') {
    await bridgeStartRepair(bridgeCtx, { actorOpenId, chatId });
    return;
  }

  const attempt = bridgeCtx.repairAttempt;
  if (!attempt) {
    await bridgeSend(bridgeCtx,
      chatId,
      t('当前 Runtime 没有可恢复的修复任务记录（机器人可能刚完成密钥更新并重启）。本命令不会启动新的授权；请查看机器人发送的验证结果，确认上一次任务已结束后再发送 /repair。'),
    );
    return;
  }
  if (attempt.actorOpenId !== actorOpenId) {
    await bridgeSend(bridgeCtx, chatId, t('另一位用户正在修复该机器人，本次不会显示其授权信息。'));
    return;
  }
  if (operation === 'cancel') {
    let snapshot;
    try {
      const result = await bridgeCtx.repair.cancel(bridgeRepairArgs(bridgeCtx, attempt));
      snapshot = repairSnapshot(result, { botId: bridgeCtx.botId });
      attempt.snapshot = snapshot;
    } catch {
      await bridgeSend(bridgeCtx, chatId, t('暂时无法取消修复任务，请稍后重试。'));
      return;
    }
    if (snapshot.state === 'cancelled') {
      attempt.stopped = true;
      bridgeCtx.repairMonitorVersion += 1;
    }
    await bridgeSend(bridgeCtx, chatId, bridgeRepairStatusText(bridgeCtx, snapshot));
    return;
  }

  let snapshot;
  try {
    snapshot = await bridgeRefreshRepairAttempt(bridgeCtx, attempt);
  } catch {
    await bridgeSend(bridgeCtx, chatId, t('暂时无法查询修复状态，请稍后重试。'));
    return;
  }
  if (operation === 'qr') {
    if (!REPAIR_ACTIVE_STATES.has(snapshot.state) || !attempt.verificationUrl) {
      await bridgeSend(bridgeCtx, chatId, bridgeRepairStatusText(bridgeCtx, snapshot, { verificationFocused: true }));
      return;
    }
    await bridgeSendRepairQr(bridgeCtx, chatId, attempt.verificationUrl, snapshot);
    return;
  }
  await bridgeSend(bridgeCtx, chatId, bridgeRepairStatusText(bridgeCtx, snapshot, {
    verificationFocused: operation === 'verify',
  }));
}

export function bridgeRepairArgs(bridgeCtx, attempt) {
  return {
    botId: bridgeCtx.botId,
    attemptId: attempt.attemptId,
    actorOpenId: attempt.actorOpenId,
    chatId: attempt.chatId,
  };
}

export async function bridgeStartRepair(bridgeCtx, { actorOpenId, chatId }) {
  const previous = bridgeCtx.repairAttempt;
  let restarted = false;
  if (previous && REPAIR_ACTIVE_STATES.has(previous.snapshot.state)) {
    if (previous.actorOpenId !== actorOpenId) {
      await bridgeSend(bridgeCtx, chatId, t('另一位用户正在修复该机器人，本次不会显示其授权信息。'));
      return;
    }
    let current;
    try {
      current = await bridgeRefreshRepairAttempt(bridgeCtx, previous);
    } catch {
      await bridgeSend(bridgeCtx, chatId, t('暂时无法查询修复状态，请稍后重试。'));
      return;
    }
    // Once Feishu has accepted the update, starting another attempt could
    // race the credential swap and callback probe. Status commands remain
    // available while that non-cancellable convergence is in progress.
    if (current.state === 'saving') {
      await bridgeSend(bridgeCtx, chatId, bridgeRepairStatusText(bridgeCtx, current));
      return;
    }
    // Feishu launcher links carry one-time user codes. Opening one with the
    // wrong Open Platform account can consume it even though authorization
    // did not succeed, so a fresh bare /repair must replace a still-waiting
    // attempt instead of redisplaying the same unusable URL.
    if (REPAIR_AUTHORIZATION_STATES.has(current.state)) {
      let cancelled;
      try {
        cancelled = repairSnapshot(
          await bridgeCtx.repair.cancel(bridgeRepairArgs(bridgeCtx, previous)),
          { botId: bridgeCtx.botId },
        );
        previous.snapshot = cancelled;
      } catch {
        await bridgeSend(bridgeCtx, chatId, t('暂时无法取消旧修复任务，未生成新链接；请稍后重试。'));
        return;
      }
      if (!REPAIR_TERMINAL_STATES.has(cancelled.state)) {
        await bridgeSend(bridgeCtx, chatId, bridgeRepairStatusText(bridgeCtx, cancelled));
        return;
      }
      previous.stopped = true;
      bridgeCtx.repairMonitorVersion += 1;
      restarted = cancelled.state === 'cancelled';
    } else if (REPAIR_TERMINAL_STATES.has(current.state)) {
      previous.stopped = true;
      bridgeCtx.repairMonitorVersion += 1;
    }
  }

  let snapshot;
  try {
    snapshot = repairSnapshot(await bridgeCtx.repair.start({
      botId: bridgeCtx.botId,
      actorOpenId,
      chatId,
    }), { botId: bridgeCtx.botId });
    snapshot = await bridgeWaitForRepairLink(bridgeCtx, snapshot, { actorOpenId, chatId });
  } catch {
    await bridgeSend(bridgeCtx, chatId, t('修复流程暂时失败，现有机器人连接不受影响；请稍后发送 /repair 重试。'));
    return;
  }
  const attempt = {
    attemptId: snapshot.attemptId,
    actorOpenId,
    chatId,
    snapshot,
    verificationUrl: null,
    stopped: false,
    announcedSaving: false,
    announcedTerminal: false,
  };
  bridgeCtx.repairAttempt = attempt;

  if (snapshot.verificationUrl) {
    try {
      attempt.verificationUrl = safeRepairUrl(snapshot.verificationUrl, bridgeCtx.appId);
    } catch {
      attempt.stopped = true;
      await bridgeCtx.repair.cancel(bridgeRepairArgs(bridgeCtx, attempt)).catch(() => undefined);
      await bridgeSend(bridgeCtx, chatId, t('飞书返回了无法安全验证的授权链接，已中止本次修复。'));
      return;
    }
  }
  if (REPAIR_TERMINAL_STATES.has(snapshot.state)) {
    attempt.announcedTerminal = true;
    if (snapshot.state !== 'succeeded') {
      await bridgeSend(bridgeCtx, chatId, bridgeRepairStatusText(bridgeCtx, snapshot));
    }
    return;
  }
  if (!attempt.verificationUrl) {
    attempt.stopped = true;
    await bridgeSend(bridgeCtx, chatId, t('飞书未返回授权链接，已中止本次修复。'));
    return;
  }
  await bridgeSendRepairLink(bridgeCtx, chatId, attempt.verificationUrl, snapshot, { restarted });
  bridgeMonitorRepair(bridgeCtx, attempt);
}

export async function bridgeWaitForRepairLink(bridgeCtx, initial, context) {
  let current = initial;
  const deadline = Date.now() + bridgeCtx.repairLinkWaitMs;
  while (!current.verificationUrl && REPAIR_ACTIVE_STATES.has(current.state)) {
    if (Date.now() >= deadline) throw new Error('Feishu repair link timed out');
    await abortableDelay(Math.min(100, bridgeCtx.repairPollIntervalMs), bridgeCtx.signal);
    current = repairSnapshot(await bridgeCtx.repair.status({
      botId: bridgeCtx.botId,
      attemptId: current.attemptId,
      actorOpenId: context.actorOpenId,
      chatId: context.chatId,
    }), { botId: bridgeCtx.botId });
  }
  return current;
}

export async function bridgeRefreshRepairAttempt(bridgeCtx, attempt) {
  const snapshot = repairSnapshot(
    await bridgeCtx.repair.status(bridgeRepairArgs(bridgeCtx, attempt)),
    { botId: bridgeCtx.botId },
  );
  if (snapshot.attemptId !== attempt.attemptId) {
    throw new Error('Feishu repair attempt changed unexpectedly');
  }
  attempt.snapshot = snapshot;
  if (snapshot.verificationUrl) {
    attempt.verificationUrl = safeRepairUrl(snapshot.verificationUrl, bridgeCtx.appId);
  }
  return snapshot;
}

export function bridgeMonitorRepair(bridgeCtx, attempt) {
  const version = ++bridgeCtx.repairMonitorVersion;
  void (async () => {
    while (!attempt.stopped && bridgeCtx.repairAttempt === attempt
      && bridgeCtx.repairMonitorVersion === version
      && !bridgeCtx.signal?.aborted) {
      const delayMs = Math.max(
        250,
        Math.min(10_000, attempt.snapshot.pollIntervalMs ?? bridgeCtx.repairPollIntervalMs),
      );
      await abortableDelay(delayMs, bridgeCtx.signal);
      if (attempt.stopped || bridgeCtx.repairAttempt !== attempt || bridgeCtx.repairMonitorVersion !== version) return;
      const snapshot = await bridgeRefreshRepairAttempt(bridgeCtx, attempt);
      if (snapshot.state === 'saving' && !attempt.announcedSaving) {
        attempt.announcedSaving = true;
        await bridgeSend(bridgeCtx,
          attempt.chatId,
          t('授权已确认，正在发送并等待测试按钮回调；收到真实回调后才会完成。'),
        );
      }
      if (REPAIR_TERMINAL_STATES.has(snapshot.state)) {
        attempt.stopped = true;
        // Runtime sends the verified-success notice before resolving the
        // controller probe. Avoid duplicating it here; failure terminals
        // still need an explicit chat-side explanation.
        if (snapshot.state !== 'succeeded' && !attempt.announcedTerminal) {
          attempt.announcedTerminal = true;
          await bridgeSend(bridgeCtx, attempt.chatId, bridgeRepairStatusText(bridgeCtx, snapshot));
        }
        return;
      }
    }
  })().catch(async () => {
    if (bridgeCtx.signal?.aborted || attempt.stopped || bridgeCtx.repairAttempt !== attempt) return;
    attempt.stopped = true;
    bridgeCtx.logger.warn?.('[dsh-feishu] callback repair status monitoring failed');
    await bridgeSend(bridgeCtx,
      attempt.chatId,
      t('修复状态查询中断，现有机器人连接不受影响；发送 /repair status 重试查询。'),
    ).catch(() => undefined);
  });
}

export async function bridgeSendRepairLink(bridgeCtx, chatId, url, snapshot, { restarted = false } = {}) {
  const remaining = snapshot.remainingSeconds
    ?? (snapshot.expiresAt ? Math.max(0, Math.ceil((snapshot.expiresAt - Date.now()) / 1000)) : null);
  const expiry = remaining === null
    ? t('链接为短期有效')
    : t('链接约 {minutes} 分钟后过期', { minutes: Math.max(1, Math.ceil(remaining / 60)) });
  await bridgeSend(bridgeCtx, chatId, [
    restarted ? t('旧授权链接已作废，已生成新的修复链接。') : t('🔧 准备补全权限与回调。'),
    t('本次会增量添加当前缺少项：卡片回调 card.action.trigger；im:message.group_msg（用于接收未 @ 的群消息）；im:message.group_msg.include_bot:read（用于接收群内其他机器人消息）；飞书显示为“获取单聊、群组消息”的租户权限 im:message:readonly（用于读取用户消息中的图片或文件）；im:resource（用于上传机器人发送的图片或文件）；im:message.group_at_msg.include_bot:readonly（用于接收群内其他机器人 @ 当前机器人的消息）；以及原生命令面板所需的 application:app_slash_command:read / write。群回复方式保持不变，实际收到的群消息和文件会自动保存。确认页只会显示当前缺少的项；若出现上述范围之外的配置，请取消。'),
    '',
    t('当前设备直接打开：'),
    url,
    '',
    t('若要用另一台设备扫码，发送 /repair qr。{expiry}。', { expiry }),
  ].join('\n'));
}

export async function bridgeSendRepairQr(bridgeCtx, chatId, url, snapshot) {
  try {
    const image = await QRCode.toBuffer(url, {
      errorCorrectionLevel: 'M', margin: 1, width: 480, type: 'png',
    });
    const uploaded = await bridgeCtx.client.im.v1.image.create({
      data: { image_type: 'message', image },
    });
    const imageKey = nonEmptyString(uploaded?.image_key) ?? nonEmptyString(uploaded?.data?.image_key);
    if (!imageKey) throw new Error('Feishu QR upload returned no image key');
    const remaining = snapshot.remainingSeconds
      ?? (snapshot.expiresAt ? Math.max(0, Math.ceil((snapshot.expiresAt - Date.now()) / 1000)) : null);
    const remainingText = remaining === null
      ? ''
      : t('（剩余约 {minutes} 分钟）', { minutes: Math.max(1, Math.ceil(remaining / 60)) });
    await bridgeSend(bridgeCtx,
      chatId,
      t('请用另一台设备扫码完成授权{remaining}。', { remaining: remainingText }),
    );
    const response = await bridgeCtx.client.im.v1.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'image',
        content: JSON.stringify({ image_key: imageKey }),
      },
    });
    if (response?.code && response.code !== 0) throw new Error('Feishu QR message send failed');
  } catch {
    await bridgeSend(bridgeCtx, chatId, t('二维码暂时无法发送，请直接打开授权链接：\n{url}', { url }));
  }
}

export function bridgeRepairStatusText(bridgeCtx, snapshot, { verificationFocused = false } = {}) {
  if (snapshot.state === 'succeeded') {
    return t('✅ 修复完成：已实测收到 card.action.trigger，菜单按钮现在可用。');
  }
  if (snapshot.state === 'expired' || snapshot.error?.code === 'expired_token') {
    return t('授权链接已过期；平台未返回成功结果，无法确认已修复。发送 /repair 生成新链接。');
  }
  if (snapshot.state === 'cancelled' || snapshot.error?.code === 'abort') {
    return t('已取消本次修复授权，未确认完成修复。');
  }
  if (snapshot.error?.code === 'access_denied') {
    return t('你已取消或拒绝授权，没有确认修复；发送 /repair 可重试。');
  }
  if (snapshot.error?.code === 'card_action_probe_timeout'
    || snapshot.error?.code === 'card-action-probe-timeout') {
    return t('授权已提交，但未收到测试按钮回调。可能尚未点击或配置仍在传播；稍后发送 /repair verify 查询，不要盲目重复授权。');
  }
  if (snapshot.state === 'error') {
    return t('修复流程暂时失败，现有机器人连接不受影响；发送 /repair 可重试。');
  }
  if (snapshot.state === 'saving') {
    return t('授权已确认，正在等待专用测试按钮的真实回调；回调到达前不会宣告成功。');
  }
  if (verificationFocused) {
    return t('授权尚未完成，暂时不能验证卡片按钮。请先打开授权链接并确认。');
  }
  const remaining = snapshot.remainingSeconds === null
    ? ''
    : t('，剩余约 {minutes} 分钟', { minutes: Math.max(1, Math.ceil(snapshot.remainingSeconds / 60)) });
  return t('修复任务正在等待授权{remaining}。发送 /repair qr 可获取二维码，/repair cancel 可取消。', { remaining });
}
