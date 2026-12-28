import {
  createFileRoute,
  Outlet,
  Link,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { NotificationBell } from "@/components/notification-bell";
import frellsenLogo from "@/assets/frellsen-logo-white.png";
import { toast } from "sonner";
import {
  LayoutDashboard,
  Building2,
  ListChecks,
  Target,
  Upload,
  BarChart3,
  Users,
  History,
  LogOut,
  Loader2,
  ShieldAlert,
  Lightbulb,
  FileText,
  BookOpen,
  FileSignature,
  TrendingUp,
  KeyRound,
  ChevronDown,
  Eye,
  MoreHorizontal,
  Copy,
  Leaf,
  MapPin,
  Wrench,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";


import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { GlobalImportIndicator } from "@/components/global-import-indicator";
import { ViewAsProvider, useViewAs } from "@/contexts/view-as-context";
import { AfdelingProvider, useAfdeling } from "@/contexts/afdeling-context";
import { AfdelingVaelger } from "@/components/afdeling-vaelger";
import { ViewAsBanner } from "@/components/view-as-banner";
import { ViewAsPickerDialog } from "@/components/view-as-picker-dialog";


export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  return (
    <ViewAsProvider>
      <AfdelingProvider>
        <AuthenticatedShell />
      </AfdelingProvider>
    </ViewAsProvider>
  );
}


function AuthenticatedShell() {
  const auth = useAuth();
  const navigate = useNavigate();
  const { location } = useRouterState();

  useEffect(() => {
    if (!auth.loading && !auth.session) {
      navigate({ to: "/login" });
    }
  }, [auth.loading, auth.session, navigate]);

  const isAdmin = auth.role === "admin";
  const viewAs = useViewAs();
  const afd = useAfdeling();
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    if (!auth.loading && auth.session && !isAdmin && location.pathname.startsWith("/admin")) {
      navigate({ to: "/dashboard" });
    }
  }, [auth.loading, auth.session, isAdmin, location.pathname, navigate]);

  const isTm = auth.role === "telemarketing";
  useEffect(() => {
    if (!auth.loading && auth.session && isTm && !location.pathname.startsWith("/kontaktlister") && !location.pathname.startsWith("/profil")) {
      navigate({ to: "/kontaktlister", replace: true });
    }
  }, [auth.loading, auth.session, isTm, location.pathname, navigate]);

  const handleLogoutEarly = async () => {
    await supabase.auth.signOut();
    navigate({ to: "/login" });
  };

  if (auth.loading || !auth.session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (isTm) {
    const tilladt = location.pathname.startsWith("/kontaktlister") || location.pathname.startsWith("/profil");
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <header className="flex items-center gap-4 px-4 py-2 bg-red-900 text-primary-foreground">
          <img src={frellsenLogo} alt="Frellsen" className="h-8 w-auto object-contain" />
          <Link to="/kontaktlister" className="flex items-center gap-2 text-sm font-medium px-2 py-1 rounded-md bg-primary-foreground/10">
            <ListChecks className="h-4 w-4" /> Kontaktlister
          </Link>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="text-primary-foreground/80">{auth.fullName || auth.user?.email} · Telemarketing</span>
            <Button size="sm" variant="ghost" className="text-primary-foreground hover:bg-primary-foreground/10" onClick={handleLogoutEarly}>
              <LogOut className="h-4 w-4 mr-1" /> Log ud
            </Button>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">
          {tilladt ? <Outlet /> : <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />}
        </main>
      </div>
    );
  }

  // Bruger uden afdelingsadgang ser tomme lister og nul-tal overalt — det
  // ligner en nedbrudt app. Spær i stedet med en tydelig besked.
  if (afd.hasNoAccess) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6">
        <div className="max-w-md text-center space-y-4">
          <img src={frellsenLogo} alt="Frellsen" className="h-12 w-auto mx-auto object-contain invert" />
          <h1 className="text-xl font-semibold">Din bruger mangler afdelingsadgang</h1>
          <p className="text-sm text-muted-foreground">
            Din bruger mangler afdelingsadgang. Kontakt en administrator.
          </p>
          <Button variant="outline" onClick={handleLogoutEarly}>
            <LogOut className="h-4 w-4 mr-2" /> Log ud
          </Button>
        </div>
      </div>
    );
  }



  // Salgssupport har ingen egen portefølje/budget — skjul "Min salgsstatistik".
  const isSupport = auth.role === "salgssupport";
  const navItems = [
    { to: "/dashboard", label: "Mit overblik", shortLabel: "Overblik", icon: LayoutDashboard },
    { to: "/virksomheder", label: "Virksomheder", shortLabel: "Firmaer", icon: Building2 },
    { to: "/min-portefoelje", label: "Min salgsstatistik", shortLabel: "Statistik", icon: TrendingUp },
    ...(isSupport ? [] : [{ to: "/maskiner-service", label: "Maskiner & Service", shortLabel: "Maskiner", icon: Wrench }]),
    { to: "/aftaler", label: "Aftaler", shortLabel: "Aftaler", icon: FileText },
    { to: "/tilbud", label: "Tilbud", shortLabel: "Tilbud", icon: FileSignature },
    ...(isSupport
      ? []
      : [{ to: "/kontaktlister", label: "Kontaktlister", shortLabel: "Lister", icon: ListChecks }]),
    { to: "/konkurrenter", label: "Konkurrenter", shortLabel: "Konkur.", icon: ShieldAlert },
    { to: "/salgsmuligheder", label: "Salgsmuligheder", shortLabel: "Salg", icon: Target },
    ...(auth.maaSeAfdelingspotentiale && !viewAs.isImpersonating
      ? [{ to: "/afdelingspotentiale", label: "Afdelingspotentiale", shortLabel: "Potentiale", icon: Lightbulb }]
      : []),
    // Kun Java Brænderiet (afdeling 21) har te-sortimentslogik.
    ...(auth.afdelinger.includes(21) && afd.afdelingFilter === 21
      ? [{ to: "/te-sortiment", label: "Te-sortiment", shortLabel: "Te", icon: Leaf }]
      : []),
  ];


  const adminItems = [
    { to: "/admin/tilbudskatalog", label: "Tilbudskatalog", icon: FileText },
    { to: "/admin/materialer", label: "Materialer", icon: BookOpen },
    { to: "/admin/import", label: "Import", icon: Upload },
    { to: "/admin/importhistorik", label: "Importhistorik", icon: History },
    { to: "/admin/brugere", label: "Brugerstyring", icon: Users },
    { to: "/admin/dubletter", label: "Dubletter", icon: Copy },
    { to: "/admin/soesterkonti", label: "Søsterkonti", icon: Copy },
    { to: "/admin/efterfoelgere", label: "Mulige efterfølgere", icon: Copy },
    { to: "/admin/koblingsforslag", label: "P-enheder: koblingsforslag", icon: MapPin },
    { to: "/admin/maskiner-uden-afdeling", label: "Maskiner uden afdeling", icon: Copy },
    { to: "/admin/maskiner-uden-aftale", label: "Maskiner uden aftale og aflæsning", icon: Copy },
    { to: "/admin/overblik", label: "Admin-overblik", icon: BarChart3 },
    { to: "/admin/salesbot", label: "SalesBot", icon: Lightbulb },
    { to: "/admin/postnumre", label: "Postnumre og regioner", icon: MapPin },
  ];

  const handleLogout = async () => {
    await supabase.auth.signOut();
    navigate({ to: "/login" });
  };

  // Skjul admin-værktøjer fra sidemenuen mens admin "ser som" sælger.
  const showAdminNav = isAdmin && !viewAs.isImpersonating;


  return (
    <div className="min-h-screen flex bg-background">
      <aside className="hidden md:flex w-64 flex-col bg-red-900 text-primary-foreground sticky top-0 h-screen self-start">
        <div className="px-6 py-5 border-b border-primary-foreground/10 flex items-center justify-center shrink-0">
          <img src={frellsenLogo} alt="Frellsen siden 1897" className="h-12 w-auto object-contain" />
        </div>
        <div className="px-3 py-3 border-b border-primary-foreground/10 shrink-0">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="w-full flex items-center gap-2 px-2 py-2 rounded-md hover:bg-primary-foreground/10 transition-colors text-left">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium truncate">
                    {viewAs.isImpersonating ? viewAs.viewAsName : auth.fullName || auth.user?.email}
                  </div>
                  <div className="text-xs text-primary-foreground/60 truncate">
                    {viewAs.isImpersonating
                      ? `Set som sælger · admin: ${auth.fullName || "dig"}`
                      : (auth.role === "admin" ? "Administrator" : auth.role === "salgssupport" ? "Salgssupport" : "Sælger") +
                        (auth.region ? ` · ${auth.region}` : "")}
                  </div>
                </div>
                <ChevronDown className="h-4 w-4 text-primary-foreground/60 shrink-0" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="bottom" className="w-64">
              {isAdmin && (
                <>
                  {viewAs.isImpersonating ? (
                    <DropdownMenuItem onClick={() => viewAs.clearViewAs()}>
                      <Eye className="h-4 w-4 mr-2" /> Tilbage til admin
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onClick={() => setPickerOpen(true)}>
                      <Eye className="h-4 w-4 mr-2" /> Se som sælger…
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem asChild>
                <Link to="/profil/password">
                  <KeyRound className="h-4 w-4 mr-2" /> Skift adgangskode
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleLogout}>
                <LogOut className="h-4 w-4 mr-2" /> Log ud
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <AfdelingVaelger className="mt-2" />
          {auth.user?.id && (

            <div className="mt-2 flex justify-end">
              <NotificationBell
                userId={auth.user.id}
                onUnreadCountChange={(n) => {
                  if (typeof window === "undefined") return;
                  const key = `welcome-toast-${auth.user!.id}`;
                  if (sessionStorage.getItem(key)) return;
                  sessionStorage.setItem(key, "1");
                  if (n > 0) {
                    toast.message(
                      n === 1
                        ? "Du har 1 ny besked fra en kollega"
                        : `Du har ${n} nye beskeder fra kolleger`,
                    );
                  }
                }}
              />
            </div>
          )}
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const active = location.pathname.startsWith(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors ${
                  active
                    ? "bg-primary-foreground/15 text-primary-foreground"
                    : "text-primary-foreground/75 hover:bg-primary-foreground/10"
                }`}
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
          {showAdminNav && (
            <>
              <div className="pt-4 pb-1 px-3 text-xs uppercase tracking-wider text-primary-foreground/40">
                Admin
              </div>
              {adminItems.map((item) => {
                const active = location.pathname.startsWith(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors ${
                      active
                        ? "bg-primary-foreground/15 text-primary-foreground"
                        : "text-primary-foreground/75 hover:bg-primary-foreground/10"
                    }`}
                  >
                    <item.icon className="h-4 w-4" />
                    {item.label}
                  </Link>
                );
              })}
            </>
          )}
        </nav>
      </aside>


      {/* Mobile top bar */}
      <div className="md:hidden fixed top-0 inset-x-0 z-20 bg-red-900 text-primary-foreground px-3 py-2 flex items-center justify-between border-b border-primary-foreground/10">
        <img src={frellsenLogo} alt="Frellsen" className="h-8 w-auto object-contain" />
        <div className="flex items-center gap-1">
          <AfdelingVaelger className="w-40" />
          {auth.user?.id && <NotificationBell userId={auth.user.id} />}

          <Button variant="ghost" size="sm" onClick={handleLogout} className="text-primary-foreground hover:bg-primary-foreground/10">
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <main className="flex-1 min-w-0 md:ml-0 pt-12 md:pt-0">
        <ViewAsBanner />
        <Outlet />
        {/* Mobile bottom nav — kun mark-relevante faner; resten under "Mere" */}
        <MobileBottomNav navItems={navItems} pathname={location.pathname} />
      </main>
      <GlobalImportIndicator />
      <ViewAsPickerDialog open={pickerOpen} onOpenChange={setPickerOpen} />
    </div>
  );
}

function MobileBottomNav({
  navItems,
  pathname,
}: {
  navItems: { to: string; label: string; shortLabel: string; icon: any }[];
  pathname: string;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  // Mark-prioritet: virksomhedssøgning er primær, dernæst overblik og aftaler.
  // Mobil: Firmaer (standard) · Aftaler · Mere. Overblik ligger øverst i Mere.
  const primaryTo = new Set(["/virksomheder", "/aftaler"]);
  const primary = ["/virksomheder", "/aftaler"].map((t) => navItems.find((i) => i.to === t)!).filter(Boolean);
  const secondary = navItems.filter((i) => !primaryTo.has(i.to));
  const moreActive = secondary.some((i) => pathname.startsWith(i.to));

  return (
    <nav
      className="md:hidden fixed bottom-0 inset-x-0 bg-card border-t border-border grid grid-cols-3 z-20"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      {primary.map((item) => {
        const active = pathname.startsWith(item.to);
        return (
          <Link
            key={item.to}
            to={item.to}
            className={`flex min-h-[52px] flex-col items-center justify-center py-1.5 text-[10px] leading-tight ${
              active ? "text-primary" : "text-muted-foreground"
            }`}
          >
            <item.icon className="h-5 w-5 mb-0.5" />
            <span className="truncate max-w-full px-1">{item.shortLabel}</span>
          </Link>
        );
      })}
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetTrigger asChild>
          <button
            type="button"
            className={`flex min-h-[52px] flex-col items-center justify-center py-1.5 text-[10px] leading-tight ${
              moreActive ? "text-primary" : "text-muted-foreground"
            }`}
          >
            <MoreHorizontal className="h-5 w-5 mb-0.5" />
            <span className="truncate max-w-full px-1">Mere</span>
          </button>
        </SheetTrigger>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader>
            <SheetTitle>Mere</SheetTitle>
          </SheetHeader>
          <div className="grid grid-cols-3 gap-3 mt-4 pb-4">
            {secondary.map((item) => {
              const active = pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-lg border p-3 text-xs ${
                    active ? "border-primary text-primary" : "border-border text-foreground"
                  }`}
                >
                  <item.icon className="h-5 w-5" />
                  <span className="truncate max-w-full text-center">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </SheetContent>
      </Sheet>
    </nav>
  );
}
