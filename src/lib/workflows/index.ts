import { registerWorkflows } from "@lovable.dev/workflows-sdk";
import { salesbotJob } from "./salesbot-job";

export default registerWorkflows({ workflows: [salesbotJob] });
