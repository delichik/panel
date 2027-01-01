// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Page, PageHeader } from '../Page';

describe('PageHeader', () => {
  it('renders the page title as a programmatically focusable h1', () => {
    render(
      <Page>
        <PageHeader title="Overview" />
      </Page>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Overview' });
    expect(heading).toHaveAttribute('tabindex', '-1');
    heading.focus();
    expect(heading).toHaveFocus();
  });
});
