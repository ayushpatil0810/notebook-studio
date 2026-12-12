import { defineConfig } from "drizzle-kit";
import { databaseUrl } from "./src/database-url.js";

const migrating = process.argv.includes("migrate");

export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/schema.ts", "./src/auth-schema.ts"],
  out: "./drizzle",
  ...(migrating
    ? {
        dbCredentials: {
          url: databaseUrl("DATABASE_MIGRATOR_URL", "db_migrator"),
        },
      }
    : {}),
});
