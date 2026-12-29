import { createServerFn } from '@tanstack/react-start';
import { kraevIntern } from '@/lib/kraev-intern';

/**
 * Tallet ved "Godkend emner": oplagte emner + "Skal afklares" (Næsten tælles ikke med). Sit eget kald, så det aldrig
 * forsinker menuen eller de øvrige tal; listen beregnes af samme kode som siden, så tallet ikke kan afvige.
 */
export const getGodkendEmnerAntal = createServerFn({ method: 'GET' })
  .middleware([kraevIntern])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    const { data: admin, error } = await sb.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
    if (error || !admin) throw new Error('Kun administratorer');
    const { hentListe } = await import('@/lib/salesbot/oplagte-db');
    const [liste, uklare] = await Promise.all([
      hentListe(sb, new Date()),
      sb.from('salesbot_signal').select('id', { count: 'exact', head: true }).eq('kilde', 'nyhed').eq('vurdering', 'god').is('cvr', null),
    ]);
    if (uklare.error) throw new Error('Optælling kunne ikke hentes');
    return { antal: liste.a.length + Math.min(uklare.count ?? 0, 100) };
  });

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
