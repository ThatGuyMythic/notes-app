import { describe, expect, it } from 'vitest';
import { absolute, metaContent, publicHost } from '../supabase/functions/preview/parse';
import { firstUrl } from '../src/ui/Preview';

describe('link previews', () => {
  it('reads Open Graph tags in either attribute order, decoding entities', () => {
    const html = `<head><meta property="og:title" content="Tom &amp; Jerry&#39;s"><meta content="A cat" name="description"></head>`;
    expect(metaContent(html, ['og:title'])).toBe("Tom & Jerry's");
    expect(metaContent(html, ['og:description', 'description'])).toBe('A cat');
    expect(metaContent(html, ['og:image'])).toBeNull();
  });
  it('makes picture addresses absolute and refuses odd schemes', () => {
    expect(absolute(new URL('https://a.com/x/y'), '/img.png')).toBe('https://a.com/img.png');
    expect(absolute(new URL('https://a.com/'), 'javascript:alert(1)')).toBeNull();
  });
  it('never fetches private or local addresses', () => {
    for (const bad of ['http://localhost/', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://192.168.0.5/', 'http://172.20.0.1/', 'http://169.254.169.254/latest', 'http://[::1]/', 'ftp://example.com/', 'http://printer.local/'])
      expect(publicHost(new URL(bad)), bad).toBe(false);
    expect(publicHost(new URL('https://example.com/page'))).toBe(true);
  });
  it('finds the first web address in a bubble, without trailing punctuation', () => {
    expect(firstUrl('look at https://example.com/a?b=1.')).toBe('https://example.com/a?b=1');
    expect(firstUrl('no links here')).toBeNull();
  });
});
