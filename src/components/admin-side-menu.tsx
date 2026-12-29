import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { BarChart3, Bot, FolderOpen, ShieldCheck, Settings, ChevronDown } from 'lucide-react';
import { adminActive, adminGroupOpen, adminGroups, adminLinks, GODKEND_EMNER_STI, parseAdminChoices } from '@/lib/admin-menu';
import { getAdminMenuCounts, getGodkendEmnerAntal } from '@/lib/admin-menu.functions';

/** Deles med siden Godkend emner, som opfrisker tallet efter en godkendelse, fjernelse eller afklaring. */
export const GODKEND_EMNER_KEY = ['admin-menu-emner'] as const;

/** Antal emner at tage stilling til. Eget kald, hentes kun for administrator, genbruges i fem minutter og giver 0 ved fejl. */
export function useGodkendEmnerAntal(userId: string | null | undefined, aktiv: boolean): number {
  const fetchEmner = useServerFn(getGodkendEmnerAntal);
  const emner = useQuery({
    queryKey: [...GODKEND_EMNER_KEY, userId ?? ''], queryFn: () => fetchEmner(), enabled: aktiv && !!userId,
    staleTime: 5 * 60_000, gcTime: 30 * 60_000, retry: false, refetchOnWindowFocus: false,
  });
  return emner.isError ? 0 : (emner.data?.antal ?? 0);
}

const directIcons = [BarChart3] as const;
const groupIcons = [Bot, FolderOpen, ShieldCheck, Settings] as const;
export function AdminSideMenu({ pathname, userId }: { pathname: string; userId: string }) {
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const key = `admin-menu-groups:${userId}`;
  useEffect(() => {
    try { setChoices(parseAdminChoices(localStorage.getItem(key))); } catch { setChoices({}); }
  }, [key]);
  const fetchCounts = useServerFn(getAdminMenuCounts);
  const counts = useQuery({
    queryKey: ['admin-menu-counts', userId], queryFn: () => fetchCounts(),
    staleTime: 5 * 60_000, gcTime: 30 * 60_000, retry: false,
    refetchOnWindowFocus: false,
  });
  const emneAntal = useGodkendEmnerAntal(userId, true);
  const data = counts.isError ? undefined : counts.data;
  const total = Object.values(data ?? {}).reduce((sum, n) => sum + n, 0);
  const rowClass = (active: boolean) => `flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors ${active ? 'bg-primary-foreground/15 text-primary-foreground' : 'text-primary-foreground/75 hover:bg-primary-foreground/10'} focus-visible:outline-2 focus-visible:outline-offset-2`;
  // Tallet på Godkend emner: på punktet, når gruppen er åben, og på SalesBot, når den er lukket. Skærmlæsere får hele sætningen.
  const emneBadge = emneAntal > 0 ? <span className="ml-auto text-xs tabular-nums text-primary-foreground/55" aria-label={`${emneAntal} emner at tage stilling til`}>{emneAntal.toLocaleString('da-DK')}</span> : null;
  const badge = (n: number | undefined) => n && n > 0 ? <span className="ml-auto text-xs tabular-nums text-primary-foreground/55" aria-label={`${n} åbne sager`}>{n.toLocaleString('da-DK')}</span> : null;
  return <div data-testid="admin-side-menu" className="space-y-1">
    <div className="pt-4 pb-1 px-3 text-xs uppercase tracking-wider text-primary-foreground/40">Admin</div>
    {adminLinks.map((item, i) => {
      const Icon = directIcons[i]!;
      const active = adminActive(pathname, item.to);
      return <Link key={item.to} to={item.to} aria-current={active ? 'page' : undefined} className={rowClass(active)}><Icon className="h-4 w-4 shrink-0" />{item.label}</Link>;
    })}
    {adminGroups.map((group, i) => {
      const Icon = groupIcons[i]!;
      const open = adminGroupOpen(pathname, group, choices);
      const active = group.items.some(item => adminActive(pathname, item.to));
      return <div key={group.id}>
        <button type="button" aria-label={group.label} aria-expanded={open} aria-controls={`admin-group-${group.id}`} className={`${rowClass(active)} w-full text-left`} onClick={() => {
          const next = { ...choices, [group.id]: !open };
          setChoices(next);
          try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Menu remains usable without storage. */ }
        }}>
          <Icon className="h-4 w-4 shrink-0" /><span>{group.label}</span>
          {group.id === 'kvalitet' && !open && <span title="Sum af de viste optællinger">{badge(total)}</span>}
          {group.id === 'salesbot' && !open && emneBadge}
          <ChevronDown className={`ml-auto h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        <div id={`admin-group-${group.id}`} hidden={!open} className="space-y-0.5 mt-0.5">
          {group.items.map(item => {
            const selected = adminActive(pathname, item.to);
            return <Link key={item.to} to={item.to} aria-current={selected ? 'page' : undefined} className={`${rowClass(selected)} pl-10 gap-2`}><span>{item.label}</span>{group.id === 'kvalitet' && badge(data?.[item.to])}{open && item.to === GODKEND_EMNER_STI && emneBadge}</Link>;
          })}
        </div>
      </div>;
    })}
  </div>;
}
