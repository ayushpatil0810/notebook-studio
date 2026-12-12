import {
  boolean,
  index,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tenants } from "./schema.js";

export const IDENTITY_TENANT_ID = "00000000-0000-4000-8000-000000000001";
export const identity = pgSchema("auth_identity");
const partition = () => uuid("tenant_id").default(IDENTITY_TENANT_ID).notNull();
const date = (column: string) => timestamp(column, { withTimezone: true });

export const user = identity.table("user", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: partition(),
  workspaceTenantId: uuid("workspace_tenant_id")
    .defaultRandom()
    .notNull()
    .unique()
    .references(() => tenants.id),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: date("created_at").defaultNow().notNull(),
  updatedAt: date("updated_at").defaultNow().notNull(),
});

export const organization = identity.table("organization", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: partition(),
  workspaceTenantId: uuid("workspace_tenant_id")
    .defaultRandom()
    .notNull()
    .unique()
    .references(() => tenants.id),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  metadata: text("metadata"),
  createdAt: date("created_at").defaultNow().notNull(),
});

export const session = identity.table(
  "session",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: partition(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: date("expires_at").notNull(),
    createdAt: date("created_at").defaultNow().notNull(),
    updatedAt: date("updated_at").defaultNow().notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    activeOrganizationId: uuid("active_organization_id").references(
      () => organization.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [index("auth_sessions_user_idx").on(table.userId)],
);

export const account = identity.table(
  "account",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: partition(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: date("access_token_expires_at"),
    refreshTokenExpiresAt: date("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: date("created_at").defaultNow().notNull(),
    updatedAt: date("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("auth_accounts_user_idx").on(table.userId),
    unique("auth_accounts_provider_account_key").on(
      table.providerId,
      table.accountId,
    ),
  ],
);

export const verification = identity.table(
  "verification",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: partition(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: date("expires_at").notNull(),
    createdAt: date("created_at").defaultNow().notNull(),
    updatedAt: date("updated_at").defaultNow().notNull(),
  },
  (table) => [index("auth_verification_identifier_idx").on(table.identifier)],
);

export const member = identity.table(
  "member",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: partition(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: date("created_at").defaultNow().notNull(),
  },
  (table) => [
    unique("auth_members_org_user_key").on(table.organizationId, table.userId),
    index("auth_members_user_idx").on(table.userId),
  ],
);

export const invitation = identity.table(
  "invitation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: partition(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").default("pending").notNull(),
    expiresAt: date("expires_at").notNull(),
    createdAt: date("created_at").defaultNow().notNull(),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("auth_invitations_org_idx").on(table.organizationId),
    index("auth_invitations_email_idx").on(table.email),
  ],
);

export const authSchema = {
  user,
  session,
  account,
  verification,
  organization,
  member,
  invitation,
};
