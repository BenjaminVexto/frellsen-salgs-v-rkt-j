import { defineSchedule, registerWorkflows, weekly } from "@lovable.dev/workflows-sdk";
import { salesbotJob } from "./salesbot-job";
import { ugensEmner } from "./ugens-emner";

/** Mandag kl. 06 dansk tid (starter et fast tidspunkt mellem 06.00 og 06.59). */
const ugensEmnerMandag = defineSchedule({
  id: "ugens-emner-mandag",
  workflow: ugensEmner,
  cadence: weekly({ on: ["mon"], at: [6] }),
  timeZone: "Europe/Copenhagen",
  input: {},
  overlapPolicy: "skip",
});

export default registerWorkflows({ workflows: [salesbotJob, ugensEmner], triggers: [ugensEmnerMandag] });
