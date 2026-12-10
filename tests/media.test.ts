import { describe, expect, it } from 'vitest';
import { formatBytes, looksLikeScreenshot, mediaType, originalName, planSizes } from '../src/lib/media/plan';

describe('display copy sizes', () => {
  it('a big photo gets thumb, medium and large, never upscaled', () => {
    expect(planSizes(4000, 3000)).toEqual([
      { size: 'thumb', w: 320, h: 240 },
      { size: 'medium', w: 1080, h: 810 },
      { size: 'large', w: 2160, h: 1620 },
    ]);
  });
  it('a small photo only gets what adds detail', () => {
    expect(planSizes(300, 200).map((s) => [s.size, s.w])).toEqual([['thumb', 300]]);
    expect(planSizes(1200, 900).map((s) => [s.size, s.w])).toEqual([['thumb', 320], ['medium', 1080]]);
    expect(planSizes(1300, 900).map((s) => s.size)).toEqual(['thumb', 'medium']);
  });
  it('portrait photos fit the long edge', () => {
    expect(planSizes(3000, 4000)[1]).toEqual({ size: 'medium', w: 810, h: 1080 });
  });
  it('video posters stop at medium', () => {
    expect(planSizes(3840, 2160, true).map((s) => s.size)).toEqual(['thumb', 'medium']);
  });
});

describe('file helpers', () => {
  it('screenshots are kept lossless', () => {
    expect(looksLikeScreenshot('IMG_1.png', 'image/png')).toBe(true);
    expect(looksLikeScreenshot('Screenshot_20261209.jpg', 'image/jpeg')).toBe(true);
    expect(looksLikeScreenshot('IMG_1.jpg', 'image/jpeg')).toBe(false);
  });
  it('stored original names are safe', () => {
    expect(originalName('My Photo (1).JPG', 'image/jpeg')).toBe('original.jpg');
    expect(originalName('clip.MOV', '')).toBe('original.mov');
    expect(originalName('weird', '')).toBe('original.bin');
    expect(originalName('x.h<e>ic', 'image/heic')).toBe('original.heic');
  });
  it('photo or video', () => {
    expect(mediaType('image/jpeg')).toBe('image');
    expect(mediaType('video/mp4')).toBe('video');
    expect(mediaType('', 'IMG_1.HEIC')).toBe('image');
    expect(mediaType('application/pdf', 'x.pdf')).toBeNull();
  });
  it('sizes read nicely', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(500 * 1024 * 1024)).toBe('500 MB');
  });
});
