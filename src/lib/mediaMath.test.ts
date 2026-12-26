import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOutputFilename,
  clampTrimRange,
  computeBitratePlan,
  computeTargetDimensions,
  fitDimensionsToBitrate,
  formatBytes,
  formatTimecode,
  isTrimOnly,
  isVideoCopyOnly,
  parseTargetSizeMb,
  parseTimecode,
} from './mediaMath';

test('formatTimecode formats seconds, minutes, and hours cleanly', () => {
  assert.equal(formatTimecode(0), '00:00.00');
  assert.equal(formatTimecode(5.432), '00:05.43');
  assert.equal(formatTimecode(75.5), '01:15.50');
  assert.equal(formatTimecode(3661.05), '1:01:01.05');
  assert.equal(formatTimecode(-4), '00:00.00');
});

test('parseTimecode parses ss, mm:ss, hh:mm:ss and rejects invalid input', () => {
  assert.equal(parseTimecode('12.5'), 12.5);
  assert.equal(parseTimecode('01:05.25'), 65.25);
  assert.equal(parseTimecode('1:02:03'), 3723);
  assert.equal(parseTimecode(''), null);
  assert.equal(parseTimecode('-5'), null);
  assert.equal(parseTimecode('01:75'), null);
  assert.equal(parseTimecode('abc'), null);
});

test('clampTrimRange enforces bounds and minimum gap', () => {
  assert.deepEqual(clampTrimRange(-2, 5, 10), { start: 0, end: 5 });
  assert.deepEqual(clampTrimRange(9.99, 12, 10), { start: 9.9, end: 10 });
  assert.deepEqual(clampTrimRange(4, 3, 10), { start: 4, end: 4.1 });
  assert.deepEqual(clampTrimRange(0, 1, 0), { start: 0, end: 0 });
});

test('isTrimOnly and isVideoCopyOnly detect stream-copy eligibility', () => {
  const base = { start: 1, end: 4, mute: false, rotate: 0 as const, resolution: 'original' as const, targetSizeMb: null };
  assert.equal(isTrimOnly(base), true);
  assert.equal(isVideoCopyOnly(base), true);
  assert.equal(isTrimOnly({ ...base, mute: true }), false);
  assert.equal(isVideoCopyOnly({ ...base, mute: true }), true);
  assert.equal(isTrimOnly({ ...base, rotate: 90 }), false);
  assert.equal(isTrimOnly({ ...base, resolution: '720' }), false);
  assert.equal(isTrimOnly({ ...base, targetSizeMb: 5 }), false);
});

test('computeTargetDimensions rotates and downscales without upscaling, staying even', () => {
  assert.deepEqual(computeTargetDimensions(1920, 1080, 0, '720'), { width: 1280, height: 720 });
  assert.deepEqual(computeTargetDimensions(1920, 1080, 90, '720'), { width: 720, height: 1280 });
  assert.deepEqual(computeTargetDimensions(640, 360, 0, '1080'), { width: 640, height: 360 });
  assert.deepEqual(computeTargetDimensions(853, 481, 0, 'original'), { width: 852, height: 480 });
});

test('computeBitratePlan computes budget and lowers bitrate on retry', () => {
  const first = computeBitratePlan({
    targetSizeMb: 2,
    durationSec: 10,
    hasAudio: true,
    attempt: 1,
  });
  assert.equal(first.targetBytes, 2_000_000);
  assert.ok(first.videoBps > 0 && first.audioBps > 0);
  assert.ok((first.totalBps * 10) / 8 < first.targetBytes);

  const retry = computeBitratePlan({
    targetSizeMb: 2,
    durationSec: 10,
    hasAudio: true,
    attempt: 2,
    previousOutputBytes: 2_600_000,
    previousVideoBps: first.videoBps,
  });
  assert.ok(retry.videoBps < first.videoBps);
  assert.ok(retry.audioBps <= first.audioBps);
});

test('computeBitratePlan sets audioBps to 0 when muted and flags tiny targets', () => {
  const muted = computeBitratePlan({
    targetSizeMb: 1,
    durationSec: 5,
    hasAudio: false,
    attempt: 1,
  });
  assert.equal(muted.audioBps, 0);

  const tiny = computeBitratePlan({
    targetSizeMb: 0.05,
    durationSec: 60,
    hasAudio: true,
    attempt: 1,
  });
  assert.equal(tiny.isTooSmall, true);
});

test('buildOutputFilename, formatBytes, and parseTargetSizeMb handle edge cases', () => {
  assert.equal(buildOutputFilename('my clip (1).mov'), 'my-clip-1-clip.mp4');
  assert.equal(buildOutputFilename('demo.mp4'), 'demo-clip.mp4');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(1_500_000), '1.50 MB');
  assert.equal(parseTargetSizeMb(''), null);
  assert.equal(parseTargetSizeMb('2.5'), 2.5);
  assert.ok(Number.isNaN(parseTargetSizeMb('0')));
  assert.ok(Number.isNaN(parseTargetSizeMb('abc')));
});

test('fitDimensionsToBitrate only shrinks when the bitrate is too low', () => {
  assert.deepEqual(fitDimensionsToBitrate(1280, 720, 5_000_000), { width: 1280, height: 720 });
  const small = fitDimensionsToBitrate(1280, 720, 400_000);
  assert.ok(small.width < 1280 && small.width % 2 === 0 && small.height % 2 === 0);
});
