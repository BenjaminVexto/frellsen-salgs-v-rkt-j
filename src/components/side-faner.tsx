import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Faner øverst på en side, hvor den valgte fane ligger i adressen. */
export function SideFaner<T extends string>({
  faner,
  aktiv,
  onSkift,
  label,
  className = "",
}: {
  faner: readonly { value: T; label: string }[];
  aktiv: T;
  onSkift: (fane: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={`px-4 md:px-8 pt-4 md:pt-6 mx-auto ${className}`}>
      <Tabs value={aktiv} onValueChange={(v) => onSkift(v as T)}>
        <TabsList aria-label={label} className="h-auto max-w-full flex-wrap justify-start">
          {faner.map((f) => (
            <TabsTrigger key={f.value} value={f.value}>
              {f.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}
