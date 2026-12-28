import { describe, expect, it } from 'vitest';
import { adminActive, adminGroupOpen, adminGroups, adminLinks, parseAdminChoices, showAdminMenu } from './admin-menu';
describe('Admin-menu', () => {
  for (const item of [...adminLinks, ...adminGroups.flatMap<{ to: string; label: string }>(g => [...g.items])]) {
    it(`markerer kun ${item.label}`, () => {
      expect(adminActive(item.to, item.to)).toBe(true);
      expect(adminActive(`${item.to}/underside`, item.to)).toBe(true);
      expect(adminActive(`${item.to}historik`, item.to)).toBe(false);
      for (const other of [...adminLinks, ...adminGroups.flatMap<{ to: string; label: string }>(g => [...g.items])]) {
        if (other.to !== item.to) expect(adminActive(item.to, other.to)).toBe(false);
      }
    });
  }
  it('skelner importhistorik fra import, men tager maskinimport med', () => {
    expect(adminActive('/admin/importhistorik', '/admin/import')).toBe(false);
    expect(adminActive('/admin/import/maskiner', '/admin/import')).toBe(true);
  });
  for (const group of adminGroups) {
    it(`${group.label} husker valg og holder aktiv gruppe åben`, () => {
      expect(adminGroupOpen('/dashboard', group, {})).toBe(false);
      expect(adminGroupOpen('/dashboard', group, { [group.id]: true })).toBe(true);
      expect(adminGroupOpen(group.items[0].to, group, { [group.id]: false })).toBe(true);
    });
  }
  it('tåler ugyldig browserhukommelse', () => {
    expect(parseAdminChoices('forkert')).toEqual({});
    expect(parseAdminChoices('{"indhold":true,"kvalitet":"true","ukendt":true}')).toEqual({ indhold: true });
  });
  it('skjuler Admin for sælger, salgssupport og Se som', () => {
    expect(showAdminMenu('admin', false)).toBe(true);
    expect(showAdminMenu('admin', true)).toBe(false);
    expect(showAdminMenu('saelger', false)).toBe(false);
    expect(showAdminMenu('salgssupport', false)).toBe(false);
  });
});
