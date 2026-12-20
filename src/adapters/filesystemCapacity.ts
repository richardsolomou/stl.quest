import fs from 'node:fs'
import path from 'node:path'

export const NOT_ENOUGH_SPACE = 'not enough free disk space for this upload'

export async function filesystemCapacity(target: string) {
  const stats = await fs.promises.statfs(target, { bigint: true })
  return { totalBytes: Number(stats.blocks * stats.bsize), freeBytes: Number(stats.bavail * stats.bsize) }
}

export async function assertUploadCapacity(stagingPath: string, bytes: number) {
  const { freeBytes } = await filesystemCapacity(path.dirname(stagingPath))
  const reserve = Math.max(256 * 1024 * 1024, Math.ceil(bytes * 0.05))
  if (freeBytes < bytes + reserve) throw new Response(NOT_ENOUGH_SPACE, { status: 507 })
}

/** Bytes still to come, by folder, from the writes that hold room in it. */
const holds = new Map<string, Set<{ bytes: number }>>()

/**
 * Holds room in `folder` for a write, or throws a 507 Response when there is none. A write of known size holds `bytes`
 * and is refused unless they fit; one of unknown size (`bytes` undefined) holds what room there is, up to `maxBytes`.
 * Writes in progress share the folder's free space: each holds what it may still write, so writes that each fit alone
 * cannot together fill the disk. The folder keeps a margin of a twentieth of its size, at most 256 MB, so a small temp
 * folder, such as the 256 MB tmpfs the container ships with, still takes writes. Call `landed` as bytes are written,
 * since the free space counts them from then on; it answers false once the write has outgrown its hold. Call `release`
 * once the write ends.
 */
export async function holdFolderRoom(folder: string, bytes: number | undefined, maxBytes: number) {
  const { totalBytes, freeBytes } = await filesystemCapacity(folder)
  const holding = holds.get(folder) ?? new Set()
  const held = [...holding].reduce((total, hold) => total + hold.bytes, 0)
  const room = freeBytes - held - Math.min(256 * 1024 * 1024, Math.ceil(totalBytes * 0.05))
  if (bytes === undefined ? room <= 0 : room < bytes) throw new Response(NOT_ENOUGH_SPACE, { status: 507 })
  const limit = bytes ?? Math.min(room, maxBytes)
  const hold = { bytes: limit }
  holds.set(folder, holding.add(hold))
  let written = 0
  return {
    landed: (more: number) => {
      written += more
      hold.bytes = Math.max(0, limit - written)
      return written <= limit
    },
    release: () => void holding.delete(hold),
  }
}
