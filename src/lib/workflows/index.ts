import { daily, defineSchedule, registerWorkflows } from "@lovable.dev/workflows-sdk";
import { salesbotJob } from "./salesbot-job";
import { oplagteEmner } from "./oplagte-emner";

/** Hver dag kl. 06 dansk tid (starter et fast tidspunkt mellem 06.00 og 06.59). */
const oplagteEmnerDagligt = defineSchedule({
  id: "oplagte-emner-dagligt",
  workflow: oplagteEmner,
  cadence: daily({ at: [6] }),
  timeZone: "Europe/Copenhagen",
  input: {},
  overlapPolicy: "skip",
});

export default registerWorkflows({ workflows: [salesbotJob, oplagteEmner], triggers: [oplagteEmnerDagligt] });
