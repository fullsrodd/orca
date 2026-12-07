import { record, records, SOURCE_LIMITS, SourceReadError } from "./bounded-json.mjs";
import {
  dateField,
  pathField,
  providerField,
  redactText,
  textField,
  uniqueRecords
} from "./snapshot-projection.mjs";
function sessionRecords(value) {
  const document = record(value);
  if (document.version !== 1 && document.version !== 2 && document.version !== 3 && document.version !== 4) {
    throw new SourceReadError("malformed");
  }
  return records(document.sessions, SOURCE_LIMITS.sessions);
}
function sourceStatus(value) {
  if (value !== "idle" && value !== "running" && value !== "waiting_permission" && value !== "interrupted" && value !== "failed") {
    throw new SourceReadError("malformed");
  }
  return value;
}
function sessionProjection(session) {
  return {
    id: textField(session.id, 200),
    title: textField(session.title, 255),
    projectPath: pathField(session.cwd),
    provider: providerField(session.provider),
    sourceStatus: sourceStatus(session.status),
    updatedAt: dateField(session.updatedAt),
    ...session.archivedAt === void 0 ? {} : { archivedAt: dateField(session.archivedAt) },
    ...session.sessionFolderId === void 0 || session.sessionFolderId === null ? {} : { folderId: textField(session.sessionFolderId, 200) }
  };
}
function sessionListProjection(value) {
  return uniqueRecords(sessionRecords(value).map(sessionProjection)).sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt)
  );
}
function messageProjection(session) {
  const events = records(session.events, SOURCE_LIMITS.events);
  const messages = [];
  let remaining = SOURCE_LIMITS.historyChars;
  let truncated = false;
  const privateValues = [session.ownershipToken, session.providerSessionId].filter(
    (value) => typeof value === "string" && value.length > 0
  );
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.kind !== "user" && event.kind !== "assistant") {
      continue;
    }
    if (messages.length >= SOURCE_LIMITS.messages || remaining <= 0) {
      truncated = true;
      break;
    }
    if (typeof event.text !== "string") {
      throw new SourceReadError("malformed");
    }
    let text = event.text;
    for (const privateValue of privateValues) {
      text = text.split(privateValue).join("[redacted]");
    }
    text = redactText(text).trim();
    const limit = Math.min(SOURCE_LIMITS.messageChars, remaining);
    if (text.length > limit) {
      truncated = true;
    }
    text = text.slice(0, limit).trim();
    if (!text) {
      continue;
    }
    messages.push({
      id: textField(event.id, 200),
      role: event.kind,
      text,
      occurredAt: dateField(event.occurredAt)
    });
    remaining -= text.length;
  }
  return { messages: messages.toReversed(), truncated };
}
export {
  messageProjection,
  sessionListProjection,
  sessionProjection,
  sessionRecords
};
