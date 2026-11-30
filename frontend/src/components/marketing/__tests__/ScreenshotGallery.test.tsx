import { render, screen } from '@testing-library/react';
import { existsSync } from 'fs';
import { join } from 'path';
import ScreenshotGallery, { SCREENSHOTS } from '../ScreenshotGallery';
import HeroIllustration from '../HeroIllustration';

describe('ScreenshotGallery', () => {
  test('shows every screenshot with its caption and a description', () => {
    render(<ScreenshotGallery />);
    const images = screen.getAllByRole('img');
    expect(images).toHaveLength(SCREENSHOTS.length);
    for (const shot of SCREENSHOTS) {
      expect(screen.getByAltText(shot.alt)).toBeInTheDocument();
      expect(screen.getByText(shot.caption)).toBeInTheDocument();
    }
  });

  test('points at screenshots that exist in public/', () => {
    for (const shot of SCREENSHOTS) {
      expect(existsSync(join(process.cwd(), 'public', shot.src))).toBe(true);
    }
  });
});

describe('HeroIllustration', () => {
  test('is decorative and hidden from assistive technology', () => {
    render(<HeroIllustration />);
    const svg = screen.getByTestId('hero-illustration');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
