// A zip file written as a stream: files stored as they are (music does not
// compress), sizes and checksums after each file, so nothing has to be read
// twice or held in memory. Plain zip, no zip64: the caller keeps the whole
// under 4 GB.
import fs from 'node:fs';
import zlib from 'node:zlib';

/** A file to put in the zip: one on disk, or bytes already in memory. */
export type ZipFile = { name: string; path: string } | { name: string; data: Buffer };

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n & 0xffff);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
// Bit 3: sizes follow the data. Bit 11: names are UTF-8.
const FLAGS = 0x0808;
// 1 January 1980, the oldest date a zip can say: nothing about when is given away.
const DOS_TIME = u16(0);
const DOS_DATE = u16(0x21);

export async function* zipStored(files: Iterable<ZipFile> | AsyncIterable<ZipFile>): AsyncGenerator<Buffer> {
  const central: Buffer[] = [];
  let offset = 0;
  for await (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const start = offset;
    const header = Buffer.concat([u32(0x04034b50), u16(20), u16(FLAGS), u16(0), DOS_TIME, DOS_DATE, u32(0), u32(0), u32(0), u16(name.length), u16(0), name]);
    yield header;
    offset += header.length;
    let crc = 0;
    let size = 0;
    for await (const chunk of 'path' in file ? fs.createReadStream(file.path, { highWaterMark: 1024 * 1024 }) : [file.data]) {
      crc = zlib.crc32(chunk as Buffer, crc);
      size += (chunk as Buffer).length;
      yield chunk as Buffer;
    }
    offset += size;
    const after = Buffer.concat([u32(0x08074b50), u32(crc), u32(size), u32(size)]);
    yield after;
    offset += after.length;
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(FLAGS), u16(0), DOS_TIME, DOS_DATE, u32(crc), u32(size), u32(size),
      u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(start), name,
    ]));
  }
  const directory = Buffer.concat(central);
  yield directory;
  yield Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(directory.length), u32(offset), u16(0)]);
}
