import { fireEvent, render, screen } from '@testing-library/react';
import { ExportProgressModal } from '../ExportProgressModal';

// Escape was blocked exactly when there was nothing left to interrupt (#1449).
it.each(['completed', 'failed', 'processing'] as const)('closes on Escape when %s', (status) => {
  const onClose = jest.fn();
  render(<ExportProgressModal isOpen status={status} onClose={onClose} />);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});
