import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { AssetStore, UploadStagingArea } from '../core/types'
import { assertUploadCapacity } from './filesystemCapacity'
import { verifyWritableDirectory } from './writableDirectory'
import { undefinedIfMissing, uploadPartMissingError } from './missingFile'

// Chunked uploads always stage on local disk under /data: resumable appends
// need random access, which final storage adapters cannot promise.
export class UploadStaging implements UploadStagingArea {
  readonly root: string

  constructor(dataRoot = process.env.DATA_DIR ?? '/data') {
    this.root = path.join(path.resolve(dataRoot), 'uploads')
  }

  async initialize() {
    await fs.promises.mkdir(this.root, { recursive: true })
  }

  async assertCapacity(bytes: number) {
    await assertUploadCapacity(this.root, bytes)
  }

  uploadPart(uploadId: string) {
    return path.join(this.root, `${validUploadId(uploadId)}.part`)
  }

  async writeUploadPart(filePath: string, bytes: Uint8Array) {
    const directory = path.dirname(filePath)
    await fs.promises.mkdir(directory, { recursive: true })
    const handle = await fs.promises.open(filePath, 'w')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await syncDirectory(directory)
  }

  async adoptUpload(sourceRef: string, uploadId: string) {
    const directory = path.dirname(uploadId)
    await fs.promises.mkdir(directory, { recursive: true })
    await fs.promises.copyFile(sourceRef, uploadId)
    const handle = await fs.promises.open(uploadId, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await syncDirectory(directory)
  }

  async finalizeUpload(_uploadId: string, stagedPath: string, destinationPath: string, assets: AssetStore) {
    await assets.finalizeUpload(stagedPath, destinationPath)
  }

  async publishUpload(stagedPath: string, destinationPath: string, assets: AssetStore) {
    const size = await this.size(stagedPath)
    if (size === 0) {
      if (await assets.exists(destinationPath)) return
      throw uploadPartMissingError(stagedPath)
    }
    const existing = await assets.stat(destinationPath)
    if (existing?.size !== size) {
      // A crash partway through a write leaves part of the file behind, so the write starts over.
      if (existing) await assets.remove(destinationPath)
      await assets.writeStream(destinationPath, Readable.toWeb(fs.createReadStream(stagedPath)) as ReadableStream, size)
    }
    await this.remove(stagedPath)
  }

  async size(filePath: string) {
    return fs.promises
      .stat(filePath)
      .then((stat) => stat.size)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return 0
        throw error
      })
  }

  async remove(filePath: string) {
    await fs.promises.rm(filePath, { force: true })
  }

  async sweepUploads(exclude: ReadonlySet<string> = new Set()) {
    await fs.promises.mkdir(this.root, { recursive: true })
    for (const name of await fs.promises.readdir(this.root)) {
      const match = /^([a-z0-9-]{10,64})\.part$/i.exec(name)
      if (!match) continue
      if (exclude.has(match[1])) continue
      const file = path.join(this.root, name)
      const stat = await undefinedIfMissing(fs.promises.stat(file))
      if (stat && Date.now() - stat.mtimeMs > 86_400_000) await fs.promises.rm(file, { force: true })
    }
  }

  async writable() {
    await verifyWritableDirectory(this.root)
  }
}

function validUploadId(uploadId: string) {
  if (!/^[a-z0-9-]{10,64}$/i.test(uploadId)) throw new Response('invalid upload id', { status: 400 })
  return uploadId
}

async function syncDirectory(directory: string) {
  const handle = await fs.promises.open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
