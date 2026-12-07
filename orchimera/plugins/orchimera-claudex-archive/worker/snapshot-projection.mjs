import { isAbsolute } from "node:path";
import { record, records, SOURCE_LIMITS, SourceReadError } from "./bounded-json.mjs";
function textField(value, max, allowEmpty = false) {
  if (typeof value !== "string" || !allowEmpty && !value.trim()) {
    throw new SourceReadError("malformed");
  }
  if (value.length > max) {
    throw new SourceReadError("too-large");
  }
  return redactText(value);
}
function redactText(value) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    "[redacted]"
  ).replace(
    /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16})\b/g,
    "[redacted]"
  ).replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [redacted]").replace(
    /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|ownershipToken|providerSessionId|password|secret|authorization)\s*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
    "$1[redacted]"
  );
}
function providerField(value) {
  if (value !== "claude" && value !== "codex") {
    throw new SourceReadError("malformed");
  }
  return value;
}
function pathField(value) {
  const path = textField(value, 4096);
  if (!isAbsolute(path)) {
    throw new SourceReadError("malformed");
  }
  return path;
}
function dateField(value) {
  const text = textField(value, 64);
  if (!Number.isFinite(Date.parse(text))) {
    throw new SourceReadError("malformed");
  }
  return text;
}
function uniqueRecords(items) {
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw new SourceReadError("malformed");
  }
  return items;
}
function projectProjection(value) {
  const document = record(value);
  if (document.version !== 1) {
    throw new SourceReadError("malformed");
  }
  return uniqueRecords(
    records(document.projects, SOURCE_LIMITS.projects).map((project) => ({
      id: textField(project.id, 200),
      name: textField(project.name, 255),
      path: pathField(project.path)
    }))
  );
}
function employeeProjection(value) {
  const document = record(value);
  if (document.version !== 1) {
    throw new SourceReadError("malformed");
  }
  const operations = document.employeeOperations === void 0 ? {} : record(document.employeeOperations);
  if (Object.keys(operations).length > SOURCE_LIMITS.folders) {
    throw new SourceReadError("too-large");
  }
  const folders = uniqueRecords(
    records(document.folders, SOURCE_LIMITS.folders).map(
      (folder) => ({
        ...folder,
        id: textField(folder.id, 200)
      })
    )
  );
  const employees = [];
  for (const folder of folders) {
    if (folder.kind === "folder") {
      continue;
    }
    if (folder.kind !== "agent") {
      throw new SourceReadError("malformed");
    }
    const id = textField(folder.agentId, 200);
    const slug = textField(folder.slug, 48);
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) {
      throw new SourceReadError("malformed");
    }
    const identityRelativePath = `agents/${slug}/IDENTITY.md`;
    if (folder.identityRelativePath !== identityRelativePath) {
      throw new SourceReadError("malformed");
    }
    const context = Object.hasOwn(operations, id) ? record(operations[id]) : void 0;
    if (context && (context.version !== 1 || context.status !== "active" && context.status !== "paused")) {
      throw new SourceReadError("malformed");
    }
    employees.push({
      id,
      folderId: folder.id,
      projectId: textField(folder.projectId, 200),
      name: textField(context?.displayName ?? folder.name, 255),
      mission: textField(context?.mission ?? folder.mission, 8e3),
      role: textField(folder.role, 160),
      provider: providerField(folder.defaultProvider),
      slug,
      identityRelativePath,
      currentWork: textField(context?.currentWork ?? "", 8e3, true),
      handoff: textField(context?.handoff ?? "", 8e3, true),
      sourceStatus: context?.status === "paused" ? "paused" : "active"
    });
  }
  return uniqueRecords(employees);
}
export {
  dateField,
  employeeProjection,
  pathField,
  projectProjection,
  providerField,
  redactText,
  textField,
  uniqueRecords
};
