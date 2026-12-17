import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

describe('UI primitives', () => {
  it('renders a button with its accessible name', () => {
    render(<Button variant="outline">Run check</Button>);
    expect(screen.getByRole('button', { name: 'Run check' })).toBeInTheDocument();
  });

  it('renders a status badge with text (not color alone)', () => {
    render(<Badge variant="operational">Operational</Badge>);
    expect(screen.getByText('Operational')).toBeInTheDocument();
  });
});
