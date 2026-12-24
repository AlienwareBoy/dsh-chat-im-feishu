import { nonEmptyString } from './format.mjs';

export function validLastSeq(value) {
  return Number.isSafeInteger(value) && value >= -1;
}

export function validEventSeq(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function watchBoundary(entry) {
  return Number.isSafeInteger(entry?.watchStartedAt) && entry.watchStartedAt >= 0
    ? entry.watchStartedAt
    : null;
}

export function watchNeedsBaseline(entry) {
  return entry && (watchBoundary(entry) !== null || !validLastSeq(entry.lastSeq));
}

export function orderedHistoryEvents(history) {
  return (Array.isArray(history?.events) ? history.events : [])
    .map((entry) => entry?.event ?? entry)
    .filter((entry) => entry && typeof entry === 'object' && validEventSeq(entry.seq))
    .sort((left, right) => left.seq - right.seq);
}

export function senderOpenId(event) {
  return nonEmptyString(event?.sender?.sender_id?.open_id)
    ?? nonEmptyString(event?.sender?.sender_id?.user_id);
}

export function strictSenderOpenId(event) {
  return nonEmptyString(event?.sender?.sender_id?.open_id);
}
