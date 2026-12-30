// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminSideMenu } from './admin-side-menu';
const { fetchCounts } = vi.hoisted(() => ({ fetchCounts: vi.fn() }));
vi.mock('@/lib/admin-menu.functions', () => ({ getAdminMenuCounts: fetchCounts }));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (f: unknown) => f }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => <a href={to} {...props}>{children}</a> }));
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); vi.restoreAllMocks(); });
function mount(client: QueryClient, pathname = "/admin/soesterkonti") {
  return render(<QueryClientProvider client={client}><AdminSideMenu pathname={pathname} userId="test-admin" /></QueryClientProvider>);
}
describe('Admin menutal', () => {
  it('SalesBot er en gruppe med tre underpunkter – Overblik, Søgning og regler, Agenter og forbrug – og uden tal', async () => {
    fetchCounts.mockResolvedValue({});
    const client = new QueryClient();
    const view = mount(client, '/admin/oplagte-emner');
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    const i = links.indexOf('/admin/oplagte-emner');
    expect(links.slice(i, i + 3)).toEqual(['/admin/oplagte-emner', '/admin/salesbot-soegning', '/admin/salesbot']);
    expect(screen.getByRole('link', { name: 'Overblik' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('link', { name: /Godkend emner/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Søgning og regler' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Agenter og forbrug' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'SalesBot' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByLabelText(/emner at tage stilling til/)).toBeNull();
    view.unmount(); client.clear();
    // Lukket gruppe: heller ikke dér står der et tal.
    const lukket = new QueryClient();
    const v2 = mount(lukket);
    expect(screen.getByRole('button', { name: 'SalesBot' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByLabelText(/emner at tage stilling til/)).toBeNull();
    v2.unmount(); lukket.clear();
  });
  it('skjuler nul og genbruger hentningen i mindst fem minutter', async () => {
    fetchCounts.mockResolvedValue({ '/admin/soesterkonti': 7, '/admin/maskiner-uden-lokation': 0 });
    const client = new QueryClient();
    const view = mount(client);
    await screen.findByLabelText('7 åbne sager');
    expect(screen.queryByLabelText('0 åbne sager')).toBeNull();
    view.unmount();
    const now = client.getQueryState(['admin-menu-counts', 'test-admin'])!.dataUpdatedAt;
    vi.spyOn(Date, "now").mockReturnValue(now + 299999);
    mount(client);
    await screen.findByLabelText('7 åbne sager');
    expect(fetchCounts).toHaveBeenCalledTimes(1);
    client.clear();
  });
  it('lader menuen stå uden tal ved hentefejl', async () => {
    fetchCounts.mockRejectedValue(new Error('Fejl'));
    const client = new QueryClient();
    mount(client);
    await waitFor(() => expect(client.getQueryCache().getAll()[0]?.state.status).toBe('error'));
    expect(screen.getByRole('link', { name: 'Søsterkonti' })).toBeTruthy();
    expect(screen.queryByLabelText(/åbne sager/)).toBeNull();
    expect(fetchCounts).toHaveBeenCalledTimes(1);
    client.clear();
  });
});
