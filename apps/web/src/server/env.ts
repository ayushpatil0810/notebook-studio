import { loadEnv, type Env } from "@repo/shared/env";

let configuration: Env | undefined;

export function webEnv(): Env {
  configuration ??= loadEnv();
  return configuration;
}
