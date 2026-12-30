import { createServerFn } from '@tanstack/react-start';
import { kraevIntern } from '@/lib/kraev-intern';

/** One non-blocking menu request; the existing page RPCs retain caller RLS. */
export const getAdminMenuCounts = createServerFn({ method: 'GET' })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const { data: admin, error } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
    if (error || !admin) throw new Error('Kun administratorer');
    const sources = [
      ['/admin/soesterkonti', 'soesterkonti_par'],
      ['/admin/maskiner-uden-lokation', 'maskiner_uden_lokation'],
      ['/admin/maskiner-uden-aftale', 'maskiner_uden_aftale_og_aflaesning'],
    ] as const;
    const entries = await Promise.all(sources.map(async ([path, rpc]) => {
      const result = await context.supabase.rpc(rpc, undefined, { head: true, count: 'exact' });
      if (result.error || result.count === null) throw new Error('Optælling kunne ikke hentes');
      return [path, result.count] as const;
    }));
    return Object.fromEntries(entries) as Record<string, number>;
  });
