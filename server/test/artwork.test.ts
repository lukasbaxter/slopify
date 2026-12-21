// Sized pictures, made by real ffmpeg. Skipped where it is not installed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { jpegOrientation } from '../src/library/artwork.ts';
import { testServer } from './helpers.ts';

const skip = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg is not installed';

/** A picture whose left half is red and right half blue. */
function picture(dir: string, name: string, width: number, height: number) {
  const file = path.join(dir, name);
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `color=red:s=${width / 2}x${height}`, '-f', 'lavfi', '-i', `color=blue:s=${width / 2}x${height}`,
    '-filter_complex', 'hstack', '-frames:v', '1', '-update', '1', '-y', file,
  ]);
  return fs.readFileSync(file);
}

/** The same JPEG with a note that it must be turned (EXIF orientation). */
function withOrientation(jpeg: Buffer, orientation: number) {
  const exif = Buffer.concat([
    Buffer.from('Exif\0\0MM\0*\0\0\0\x08', 'latin1'),
    Buffer.from([0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]),
  ]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(exif.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, exif, jpeg.subarray(2)]);
}

/** Width, height, and the colour in the middle of the top and bottom quarters and the left and right ones. */
function look(bytes: Buffer, dir: string) {
  const file = path.join(dir, `look-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(file, bytes);
  const [width, height] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).toString().trim().split(',').map(Number);
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-noautorotate', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const colour = (x: number, y: number) => {
    const at = (Math.floor(y) * width! + Math.floor(x)) * 3;
    return raw[at]! > 150 && raw[at + 2]! < 100 ? 'red' : raw[at + 2]! > 150 && raw[at]! < 100 ? 'blue' : 'other';
  };
  return {
    width, height,
    top: colour(width! / 2, height! / 8), bottom: colour(width! / 2, (height! * 7) / 8),
    left: colour(width! / 8, height! / 2), right: colour((width! * 7) / 8, height! / 2),
  };
}

test('a picture in a size: square, cut from the middle, the next size up, never enlarged', { skip }, async () => {
  const s = await testServer();
  const tmp = path.dirname(s.music.dir);
  const id = s.services.artwork.store(picture(tmp, 'wide.png', 800, 400), s.clock.now)!;
  const get = (query = '') => s.app.inject({ method: 'GET', url: `/api/v1/art/${id}${query}` });

  const original = await get();
  assert.equal(original.headers['content-type'], 'image/png');
  assert.deepEqual([look(original.rawPayload, tmp).width, look(original.rawPayload, tmp).height], [800, 400]);

  const small = await get('?size=100');
  assert.equal(small.statusCode, 200);
  assert.equal(small.headers['content-type'], 'image/jpeg');
  assert.match(String(small.headers['cache-control']), /immutable/);
  const seen = look(small.rawPayload, tmp);
  assert.deepEqual([seen.width, seen.height, seen.left, seen.right], [160, 160, 'red', 'blue']);
  assert.ok(small.rawPayload.length < original.rawPayload.length * 4);
  // Asked again: the kept copy.
  assert.deepEqual((await get('?size=160')).rawPayload, small.rawPayload);

  // Larger than the picture: as large as it gets without enlarging, still square.
  const large = look((await get('?size=1280')).rawPayload, tmp);
  assert.deepEqual([large.width, large.height], [400, 400]);

  assert.equal((await get('?size=0')).statusCode, 400);
  assert.equal((await s.app.inject({ method: 'GET', url: `/api/v1/art/${'0'.repeat(64)}?size=64` })).statusCode, 404);
});

test('a phone photo stored sideways comes out upright when resized', { skip }, async () => {
  const s = await testServer();
  const tmp = path.dirname(s.music.dir);
  const plain = picture(tmp, 'photo.jpg', 400, 200);
  assert.equal(jpegOrientation(plain), 1);
  // "Turn me a quarter clockwise to see me right": the red left side belongs on top.
  const sideways = withOrientation(plain, 6);
  assert.equal(jpegOrientation(sideways), 6);
  const id = s.services.artwork.store(sideways, s.clock.now)!;
  const sized = look((await s.app.inject({ method: 'GET', url: `/api/v1/art/${id}?size=64` })).rawPayload, tmp);
  assert.deepEqual([sized.width, sized.height, sized.top, sized.bottom], [64, 64, 'red', 'blue']);
  // Upside down.
  const flipped = s.services.artwork.store(withOrientation(plain, 3), s.clock.now)!;
  const turned = look((await s.app.inject({ method: 'GET', url: `/api/v1/art/${flipped}?size=64` })).rawPayload, tmp);
  assert.deepEqual([turned.left, turned.right], ['blue', 'red']);
  // Bytes that only start like a JPEG do not upset anything.
  assert.equal(jpegOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00])), 1);
});
