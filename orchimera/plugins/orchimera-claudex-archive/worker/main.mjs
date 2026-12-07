// orchimera-claudex-archive: the old Claudex's saved projects, AI employees and chats, read only.
import { ClaudexSnapshotReader } from './snapshot-reader.mjs'

export default async function activate(orca) {
  const reader = new ClaudexSnapshotReader()
  orca.panels.handle('archive.snapshot', async () => reader.loadSnapshot())
  // The id is validated by the reader (relay:<id>); panel input never names a path.
  orca.panels.handle('archive.session', async (data) => reader.loadSession(String(data?.sessionId ?? '')))
  orca.log('claudex archive ready')
}
