import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ErrorBoundary } from '@/features/errors/ErrorBoundary';
import { NotFoundPage } from '@/features/errors/NotFoundPage';

function Exploding(): never {
  throw new Error('boom');
}

describe('ErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders children normally when nothing throws', () => {
    render(
      <ErrorBoundary>
        <p>Working content</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Working content')).toBeInTheDocument();
  });

  it('shows a recoverable error screen instead of a blank page when a child throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <ErrorBoundary>
        <Exploding />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByText(/Your monitoring keeps running on the server/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload cloudpulse/i })).toBeInTheDocument();
  });
});

describe('NotFoundPage', () => {
  it('offers a route back to the workspace', () => {
    render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );
    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to workspace/i })).toHaveAttribute('href', '/');
  });

  it('supports a standalone full-page variant for public routes', () => {
    const { container } = render(
      <MemoryRouter>
        <NotFoundPage standalone />
      </MemoryRouter>,
    );
    expect(container.firstElementChild).toHaveClass('min-h-dvh');
  });
});
