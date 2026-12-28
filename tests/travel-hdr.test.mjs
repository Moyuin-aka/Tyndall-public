import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildTravelEntriesFromR2,
  formatAperture,
  parseExifDateTime,
} from '../src/utils/travel-gallery.ts';

test('formats both legacy aperture values and CMS values with a single f/ prefix', () => {
  for (const value of ['1.6', 'f/1.6', 'f/f/1.6']) {
    assert.equal(formatAperture(value), 'f/1.6');
  }
});

test('R2 galleries keep HEIC sources paired with previews and preserve legacy JPEG/WebP entries', () => {
  const cwd = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), 'tyndall-hdr-gallery-'));
  try {
    process.chdir(directory);
    const trip = join(directory, 'src/content/travel/trip');
    mkdirSync(trip, { recursive: true });
    writeFileSync(join(trip, 'exif.json'), JSON.stringify([
      { webp: 'photo.webp', hdr_original: '原片.heic', width: 1600, height: 1200 },
      { webp: 'hdr.jpg', hdr: 'gain-map', width: 4000, height: 3000 },
      { webp: 'legacy.webp' },
      { webp: 'unsafe.webp', hdr_original: '../other.heic' },
    ]));
    const [result] = buildTravelEntriesFromR2([{ slug: 'trip', data: { when: '2026-10' } }], 'https://pic.example');
    const find = (name) => result.photos.find((photo) => photo.url.endsWith(name));
    assert.equal(find('photo.webp').originalUrl, 'https://pic.example/travel/trip/img/%E5%8E%9F%E7%89%87.heic');
    assert.equal(find('photo.webp').width, 1600);
    assert.equal(find('hdr.jpg').originalUrl, undefined);
    assert.equal(find('hdr.jpg').width, 4000);
    assert.equal(find('legacy.webp').originalUrl, undefined);
    assert.equal(find('unsafe.webp').originalUrl, undefined);
    assert.equal(result.photos.length, 4);
  } finally {
    process.chdir(cwd);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('parseExifDateTime parses EXIF colon timestamps and JS Date.toString() timestamps with localized timezones', () => {
  assert.equal(
    parseExifDateTime('Sat Dec 26 2026 12:22:07 GMT+0800 (新加坡标准时间)'),
    Date.parse('2026-12-26T12:22:07+08:00'),
  );
  assert.equal(
    parseExifDateTime('Sat Dec 26 2026 12:29:41 GMT+0800 (Singapore Standard Time)'),
    Date.parse('2026-12-26T12:29:41+08:00'),
  );
  assert.equal(
    parseExifDateTime('2026:12:26 12:22:07'),
    Date.parse('2026-12-26T12:22:07'),
  );
  assert.equal(
    parseExifDateTime('2026-12-26T12:22:07+08:00'),
    Date.parse('2026-12-26T12:22:07+08:00'),
  );
  assert.equal(parseExifDateTime(''), null);
  assert.equal(parseExifDateTime(undefined), null);
});

test('R2 galleries sort photos chronologically when exif date_time uses JS Date.toString() format', () => {
  const cwd = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), 'tyndall-hdr-sort-'));
  try {
    process.chdir(directory);
    const trip = join(directory, 'src/content/travel/shenzhen-bay');
    mkdirSync(trip, { recursive: true });
    writeFileSync(join(trip, 'exif.json'), JSON.stringify([
      {
        webp: 'DSC_0666.webp',
        date_time: 'Sat Dec 26 2026 12:29:41 GMT+0800 (Singapore Standard Time)',
      },
      {
        webp: 'IMG_9832.jpg',
        hdr: 'gain-map',
        date_time: 'Sat Dec 26 2026 12:22:07 GMT+0800 (新加坡标准时间)',
      },
      {
        webp: 'DSC_0698.jpg',
        date_time: 'Sat Dec 26 2026 13:40:31 GMT+0800 (新加坡标准时间)',
      },
    ]));
    const [result] = buildTravelEntriesFromR2(
      [{ slug: 'shenzhen-bay', data: { when: '2026-12' } }],
      'https://pic.example',
    );
    assert.deepEqual(
      result.exifData.map((item) => item.webp),
      ['IMG_9832.jpg', 'DSC_0666.webp', 'DSC_0698.jpg'],
    );
  } finally {
    process.chdir(cwd);
    rmSync(directory, { recursive: true, force: true });
  }
});
