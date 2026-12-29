import * as dotenv from "dotenv";
import winston from "winston";
import { ServerEnv } from "./ServerEnv";
dotenv.config();

// Stdout is the only log sink: the host's Alloy ships each container's stdout to Loki as
// {service_name="openfront"} and lifts `environment` and `subdomain` from these records
// into structured metadata (openfront-fleet config.alloy.j2), so keep both in defaultMeta.
const addSeverityFormat = winston.format((info) => {
  return {
    ...info,
    severity: info.level,
  };
});

const logger = winston.createLogger({
  level: "info",
  format: winston.format.combine(
    winston.format.timestamp(),
    addSeverityFormat(),
    winston.format.json(),
  ),
  defaultMeta: {
    service: "openfront",
    environment: ServerEnv.gameEnvName(),
    subdomain: ServerEnv.subdomain(),
  },
  transports: [new winston.transports.Console()],
});

export { logger };
