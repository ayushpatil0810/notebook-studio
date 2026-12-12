import { afterAll, beforeAll } from "vitest";
import { createTenantDatabase } from "../src/with-tenant.js";
import { databaseFixtures } from "./database-fixtures.js";

export function repositoryFixtures() {
  const fixture = databaseFixtures();
  const { withTenant, close } = createTenantDatabase(fixture.appUrl);
  beforeAll(fixture.seed);
  afterAll(() =>
    Promise.all([close(), fixture.cleanup()]).then(() => undefined),
  );
  return { ...fixture, withTenant };
}
