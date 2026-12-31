import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import ChatHero from './ChatHero.js';

describe('ChatHero — Centered empty state hero', () => {
  it('asks what to do and offers three starters written for a person, each sending its own sentence', () => {
    const handleSelect = vi.fn();
    render(<ChatHero onSelectPrompt={handleSelect} />);

    expect(screen.getByRole('heading', { name: 'What shall we do?' })).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Put an app on my machine“Set up a photo library for the family.”',
      'Build something“Plan a small site for my shop and start on it.”',
      'What is wrong?“Is anything of mine not working? Check my apps and machines and tell me.”',
    ]);
    for (const old of ['Propose Project Tree', 'Inspect Infrastructure', 'Propose App Spec', 'Fetch Diagnostics & Logs']) expect(screen.queryByText(old), old).toBeNull();
    expect(screen.queryByText(/Architecture design, cluster capacity/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Build something/ }));
    expect(handleSelect).toHaveBeenCalledWith('Plan a small site for my shop and start on it.');
  });

  it('says what its caller gives it to say, and hides the starters when told to', () => {
    render(<ChatHero onSelectPrompt={vi.fn()} headline="Ask about this story" subtitle="Koala knows its plan." hideStarterPrompts />);
    expect(screen.getByRole('heading', { name: 'Ask about this story' })).toBeInTheDocument();
    expect(screen.getByText('Koala knows its plan.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
