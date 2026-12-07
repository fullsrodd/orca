import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
const SOURCE_LIMITS = {
  projectBytes: 256 * 1024,
  organizationBytes: 512 * 1024,
  sessionBytes: 16 * 1024 * 1024,
  projects: 100,
  folders: 200,
  sessions: 5e3,
  events: 5e4,
  messages: 200,
  messageChars: 8e3,
  historyChars: 64e3
};
class SourceReadError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
  code;
}
function record(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SourceReadError("malformed");
  }
  return Object.fromEntries(Object.entries(value));
}
function records(value, limit) {
  if (!Array.isArray(value)) {
    throw new SourceReadError("malformed");
  }
  if (value.length > limit) {
    throw new SourceReadError("too-large");
  }
  return value.map(record);
}
function sourceFailure(error) {
  if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
    return { status: "missing" };
  }
  let code = "unavailable";
  if (error instanceof SourceReadError) {
    code = error.code;
  } else if (error && typeof error === "object" && "code" in error) {
    if (error.code === "EACCES" || error.code === "EPERM") {
      code = "permission-denied";
    }
    if (error.code === "ELOOP" || error.code === "EISDIR") {
      code = "unsafe-file";
    }
  }
  const messages = {
    "permission-denied": "Claudex\u306E\u4FDD\u5B58\u30C7\u30FC\u30BF\u3092\u8AAD\u307F\u53D6\u308B\u6A29\u9650\u304C\u3042\u308A\u307E\u305B\u3093\u3002",
    malformed: "Claudex\u306E\u4FDD\u5B58\u30C7\u30FC\u30BF\u306E\u5F62\u5F0F\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002",
    "too-large": "Claudex\u306E\u4FDD\u5B58\u30C7\u30FC\u30BF\u304C\u8AAD\u307F\u53D6\u308A\u4E0A\u9650\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002",
    "unsafe-file": "Claudex\u306E\u4FDD\u5B58\u30C7\u30FC\u30BF\u304C\u901A\u5E38\u306E\u30D5\u30A1\u30A4\u30EB\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3002",
    unavailable: "Claudex\u306E\u4FDD\u5B58\u30C7\u30FC\u30BF\u3092\u8AAD\u307F\u53D6\u308C\u307E\u305B\u3093\u3067\u3057\u305F\u3002",
    "invalid-session-id": "Claudex\u306E\u30BB\u30C3\u30B7\u30E7\u30F3ID\u304C\u7121\u52B9\u3067\u3059\u3002"
  };
  return { status: "error", error: { code, message: messages[code] } };
}
async function readBoundedJson(filePath, limit) {
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new SourceReadError("unsafe-file");
  }
  if (info.size > limit) {
    throw new SourceReadError("too-large");
  }
  const file = await open(
    filePath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const openedInfo = await file.stat();
    if (!openedInfo.isFile()) {
      throw new SourceReadError("unsafe-file");
    }
    if (openedInfo.size > limit) {
      throw new SourceReadError("too-large");
    }
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) {
        break;
      }
      length += bytesRead;
    }
    if (length > limit) {
      throw new SourceReadError("too-large");
    }
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length))
      );
    } catch {
      throw new SourceReadError("malformed");
    }
  } finally {
    await file.close();
  }
}
export {
  SOURCE_LIMITS,
  SourceReadError,
  readBoundedJson,
  record,
  records,
  sourceFailure
};
