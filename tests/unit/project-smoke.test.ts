import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';

describe('project metadata', () => {
  it('identifies the extension as 页引', () => {
    expect(pkg.name).toBe('yein');
    expect(pkg.private).toBe(true);
  });
});
