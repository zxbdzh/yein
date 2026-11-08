import { describe, expect, it } from 'vitest';
import { extractPageCapture } from '../../../src/capture/extract-page';

describe('knowledge body extraction', () => {
  it('allows an explicit larger knowledge snapshot while preserving the ordinary capture limit', () => {
    const page = document.implementation.createHTMLDocument('知识资料');
    page.body.innerHTML = `<main><p>${'正文内容'.repeat(5000)}</p><script>do not capture</script></main>`;
    const location = { href: 'https://example.com/article', protocol: 'https:', hostname: 'example.com', pathname: '/article' };

    expect(extractPageCapture(page, location).text).toHaveLength(12_000);
    const snapshot = extractPageCapture(page, location, [], 200_000);
    expect(snapshot.text).toHaveLength(20_000);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.text).not.toContain('do not capture');
    expect(extractPageCapture(page, location, ['example.com'], 200_000).text).toBe('');
  });
});
