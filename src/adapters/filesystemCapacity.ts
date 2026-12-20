import fs from 'node:fs'
import path from 'node:path'

const NOT_ENOUGH_SPACE = 'not enough free disk space for this upload'

export async function filesystemCapacity(target: string) {
  const stats = await fs.promises.statfs(target, { bigint: true })
  return { totalBytes: Number(stats.blocks * stats.bsize), freeBytes: Number(stats.bavail * stats.bsize) }
}

/** The room an upload of `bytes` needs: the bytes themselves and a margin, so the disk never fills to the last block. */
function neededBytes(bytes: number) {
  return bytes + Math.max(256 * 1024 * 1024, Math.ceil(bytes * 0.05))
}

export async function assertUploadCapacity(stagingPath: string, bytes: number) {
  const { freeBytes } = await filesystemCapacity(path.dirname(stagingPath))
  if (freeBytes < neededBytes(bytes)) throw new Response(NOT_ENOUGH_SPACE, { status: 507 })
}

/** Bytes still to come, by folder, from the writes that hold room in it. */
const holds = new Map<string, Set<{ bytes: number }>>()

/**
 * Holds room in `folder` for a write of up to `bytes`, or throws a 507 Response when there is not enough. Writes in
 * progress share the folder's free space: each holds what it may still write, so writes that each fit alone cannot
 * together fill the disk. Call `landed` as bytes are written, since the free space counts them from then on, and
 * `release` once the write ends.
 */
export async function holdUploadCapacity(folder: string, bytes: number) {
  const { freeBytes } = await filesystemCapacity(folder)
  const holding = holds.get(folder) ?? new Set()
  const held = [...holding].reduce((total, hold) => total + hold.bytes, 0)
  if (freeBytes - held < neededBytes(bytes)) throw new Response(NOT_ENOUGH_SPACE, { status: 507 })
  const hold = { bytes }
  holds.set(folder, holding.add(hold))
  return {
    landed: (written: number) => void (hold.bytes = Math.max(0, hold.bytes - written)),
    release: () => void holding.delete(hold),
  }
}
