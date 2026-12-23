import { generateVideoSlug } from './video-slug.util';

describe('generateVideoSlug', () => {
  it('should generate 11 base62 characters', () => {
    expect(generateVideoSlug()).toMatch(/^[0-9A-Za-z]{11}$/);
  });

  it('should not repeat across many generations', () => {
    const slugs = new Set(Array.from({ length: 5000 }, generateVideoSlug));
    expect(slugs.size).toBe(5000);
  });

  it('should use the whole alphabet (not only hex or digits)', () => {
    const chars = new Set(
      Array.from({ length: 500 }, generateVideoSlug).join(''),
    );
    expect([...chars].some((c) => /[g-zG-Z]/.test(c))).toBe(true);
  });
});
