// Read-only view of the old Claudex (relay-desktop) data, ported from Orchimera's
// src/main/claudex-integration (bounded reads, redaction, no symlinks, no identity files).
import { userInfo } from "node:os";
// Orchimera isolation: tests point ORCHIMERA_HOME at a scratch home.
const homedir = () => process.env.ORCHIMERA_HOME || userInfo().homedir;
import { join } from "node:path";
import { readBoundedJson, SOURCE_LIMITS, SourceReadError, sourceFailure } from "./bounded-json.mjs";
import { employeeProjection, projectProjection, uniqueRecords } from "./snapshot-projection.mjs";
import {
  messageProjection,
  sessionListProjection,
  sessionProjection,
  sessionRecords
} from "./session-projection.mjs";
function defaultSourceRoot() {
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "relay-desktop");
  }
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "relay-desktop");
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "relay-desktop");
}
class ClaudexSnapshotReader {
  sourceRoot;
  now;
  /** Main owns this location. Overrides are for isolated fixtures, never renderer inputs. */
  constructor(options = {}) {
    this.sourceRoot = options.sourceRoot ?? defaultSourceRoot();
    this.now = options.now ?? (() => /* @__PURE__ */ new Date());
  }
  async loadSnapshot() {
    const [projects, employees, sessions] = await Promise.all([
      this.asset("projects.json", SOURCE_LIMITS.projectBytes, projectProjection),
      this.asset("session-organization.json", SOURCE_LIMITS.organizationBytes, employeeProjection),
      this.asset("managed-sessions.json", SOURCE_LIMITS.sessionBytes, sessionListProjection)
    ]);
    return {
      source: "claudex",
      snapshotAt: this.now().toISOString(),
      projects,
      employees,
      sessions
    };
  }
  async loadSession(sessionId) {
    try {
      if (typeof sessionId !== "string" || !/^relay:[A-Za-z0-9._:-]{1,194}$/.test(sessionId)) {
        throw new SourceReadError("invalid-session-id");
      }
      const value = await readBoundedJson(
        join(this.sourceRoot, "managed-sessions.json"),
        SOURCE_LIMITS.sessionBytes
      );
      const sessions = sessionRecords(value);
      uniqueRecords(sessions.map(sessionProjection));
      const session = sessions.find((item) => item.id === sessionId);
      if (!session) {
        return { status: "not-found", snapshotAt: this.now().toISOString() };
      }
      return {
        status: "ready",
        snapshotAt: this.now().toISOString(),
        session: sessionProjection(session),
        ...messageProjection(session)
      };
    } catch (error) {
      return { ...sourceFailure(error), snapshotAt: this.now().toISOString() };
    }
  }
  async asset(filename, limit, project) {
    try {
      return {
        status: "ready",
        items: project(await readBoundedJson(join(this.sourceRoot, filename), limit))
      };
    } catch (error) {
      return sourceFailure(error);
    }
  }
}
export {
  ClaudexSnapshotReader
};
