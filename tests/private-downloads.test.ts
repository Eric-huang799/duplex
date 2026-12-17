import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { DownloadManager } from '../src/main/downloads'
vi.mock('electron', () => ({ app: { getPath: () => '.' }, shell: {} }))

it('applies download confirmation in private sessions without recording file data', () => {
  const session = new EventEmitter()
  const ai = {}
  const confirm = vi.fn(source => source === ai)
  const changed = vi.fn()
  const manager = new DownloadManager(new EventEmitter() as never, { snapshot: () => ({ downloads: [] }) } as never, changed, confirm)
  manager.attachPrivateSession(session as never)
  const item = { getFilename: () => 'private.txt', setSavePath: vi.fn() }
  session.emit('will-download', {}, item, ai)
  expect(confirm).toHaveBeenCalledWith(ai)
  expect(item.setSavePath).not.toHaveBeenCalled()
  session.emit('will-download', {}, item, {})
  expect(item.setSavePath).toHaveBeenCalledOnce()
  expect(changed).not.toHaveBeenCalled()
})
