import { daily, defineSchedule, registerWorkflows, weekly } from "@lovable.dev/workflows-sdk";
import { salesbotJob } from "./salesbot-job";
import { oplagteEmner } from "./oplagte-emner";
import { salesbotSoegning } from "./salesbot-soegning";
import { salesbotAflevering } from "./salesbot-aflevering";
import { kamTildeling } from "./kam-tildeling";

/** Hver dag kl. 06 dansk tid (starter et fast tidspunkt mellem 06.00 og 06.59). */
const oplagteEmnerDagligt = defineSchedule({
  id: "oplagte-emner-dagligt",
  workflow: oplagteEmner,
  cadence: daily({ at: [6] }),
  timeZone: "Europe/Copenhagen",
  input: {},
  overlapPolicy: "skip",
});

/** Natten før hverdage kl. 05 dansk tid (starter et fast tidspunkt mellem 05.00 og 05.59). Helligdage springes over i planen. */
const salesbotSoegningNat = defineSchedule({
  id: "salesbot-soegning-nat",
  workflow: salesbotSoegning,
  cadence: weekly({ on: ["mon", "tue", "wed", "thu", "fri"], at: [5] }),
  timeZone: "Europe/Copenhagen",
  input: { type: "nat" },
  overlapPolicy: "skip",
});

/**
 * Hverdage kl. 07 dansk tid (starter et fast tidspunkt mellem 07.00 og 07.59): efter nattens søgning kl. 05 og dagens
 * CVR-signaler kl. 06, så alt er fundet, før der afleveres.
 */
const salesbotAfleveringNat = defineSchedule({
  id: "salesbot-aflevering-nat",
  workflow: salesbotAflevering,
  cadence: weekly({ on: ["mon", "tue", "wed", "thu", "fri"], at: [7] }),
  timeZone: "Europe/Copenhagen",
  input: { type: "nat" },
  overlapPolicy: "skip",
});

/** Hver dag kl. 06 dansk tid: før SalesBot afleverer kl. 07, så dagens beskeder går til den rigtige KAM. */
const kamTildelingDagligt = defineSchedule({
  id: "kam-tildeling-dagligt",
  workflow: kamTildeling,
  cadence: daily({ at: [6] }),
  timeZone: "Europe/Copenhagen",
  input: {},
  overlapPolicy: "skip",
});

export default registerWorkflows({ workflows: [salesbotJob, oplagteEmner, salesbotSoegning, salesbotAflevering, kamTildeling], triggers: [oplagteEmnerDagligt, salesbotSoegningNat, salesbotAfleveringNat, kamTildelingDagligt] });
