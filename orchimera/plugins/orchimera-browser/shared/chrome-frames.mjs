// Chrome native messaging framing: 4-byte little-endian length, then UTF-8 JSON.

export function encodeFrame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.byteLength, 0)
  return Buffer.concat([header, body])
}

/** Splits a byte stream into frames; throws past `maxBytes` so a bad peer cannot pin memory. */
export class FrameReader {
  constructor(maxBytes) {
    this.maxBytes = maxBytes
    this.buffer = Buffer.alloc(0)
  }

  push(chunk) {
    this.buffer = this.buffer.byteLength ? Buffer.concat([this.buffer, chunk]) : chunk
    const frames = []
    while (this.buffer.byteLength >= 4) {
      const length = this.buffer.readUInt32LE(0)
      if (length > this.maxBytes) {
        throw new Error(`Chrome relay frame of ${length} bytes exceeds ${this.maxBytes}`)
      }
      if (this.buffer.byteLength < 4 + length) {
        break
      }
      frames.push(JSON.parse(this.buffer.subarray(4, 4 + length).toString('utf8')))
      this.buffer = this.buffer.subarray(4 + length)
    }
    return frames
  }
}
