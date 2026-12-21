import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import GoogleDriveCard from './GoogleDriveCard';
import * as credentialsApi from '../api/credentials';
import { saysItCouldNotRead } from '../../../test/read-failed';

vi.mock('../api/credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof credentialsApi>()),
  getDriveStatus: vi.fn(),
}));

const getDriveStatus = vi.mocked(credentialsApi.getDriveStatus);

const renderCard = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <GoogleDriveCard />
  </QueryClientProvider>,
);

describe('GoogleDriveCard', () => {
  it('says it could not read whether Google Drive is connected rather than that it is not, and shows it once Try again reads it', async () => {
    getDriveStatus.mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ email: 'me@example.com' });
    renderCard();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Not Connected')).toBeNull();
    expect(screen.queryByText('Connect with Google')).toBeNull();
    await saysItCouldNotRead('Google Drive connection', 'Request failed with status code 502', () => screen.findByText('Connected as me@example.com'));
  });
});
