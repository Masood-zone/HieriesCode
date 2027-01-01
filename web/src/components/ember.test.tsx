import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StatusStrip } from './StatusStrip';
import { ModePill } from './ModePill';

afterEach(cleanup);
const strip = (waiting: string | null) => render(<StatusStrip activity={{ phase: 'thinking' }} turnStart={null} outChars={0} skew={0} waiting={waiting} />);

describe('the flame', () => {
  it('burns while the model works, and is out while a card waits for the user', () => {
    const { container } = strip(null);
    expect(container.querySelector('.ember[data-lit]')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Thinking…');
    cleanup();
    expect(strip('Waiting for your approval…').container.querySelector('.ember')).toBeNull();
  });
  it('marks UltraCode, standing still', () => {
    const { container } = render(<ModePill mode="ultracode" onChange={() => {}} />);
    expect(container.querySelector('.ember')).toBeTruthy();
    expect(container.querySelector('.ember[data-lit]')).toBeNull();
  });
});
