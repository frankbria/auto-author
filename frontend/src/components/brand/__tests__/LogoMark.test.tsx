import { render, screen } from '@testing-library/react';
import { readFileSync } from 'fs';
import path from 'path';
import LogoMark from '../LogoMark';

describe('LogoMark', () => {
  it('is decorative, so screen readers skip it', () => {
    render(<LogoMark className="h-8 w-8" />);
    const mark = screen.getByTestId('logo-mark');
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(mark).toHaveAttribute('focusable', 'false');
    expect(mark).toHaveClass('h-8', 'w-8');
  });

  it('draws the same shapes as the favicon source, src/app/icon.svg', () => {
    const { container } = render(<LogoMark />);
    const icon = readFileSync(path.join(__dirname, '../../../app/icon.svg'), 'utf8');
    container.querySelectorAll('path').forEach((p) => {
      expect(icon).toContain(`d="${p.getAttribute('d')}"`);
    });
    expect(container.querySelectorAll('path')).toHaveLength(2);
  });
});
