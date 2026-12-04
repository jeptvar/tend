import type { Hono } from "hono";
import { type BackupRouteOptions, registerBackupRoutes } from "./backups.ts";
import { type ContentRouteOptions, registerContentRoutes } from "./content.ts";
import { type DomainRouteOptions, registerDomainRoutes } from "./domain.ts";
import { registerEntryRoutes } from "./entries.ts";
import { type HealthRouteOptions, registerHealthRoutes } from "./health.ts";
import { registerMediaRoutes } from "./media.ts";
import { type OverviewRouteOptions, registerOverviewRoutes } from "./overview.ts";
import { registerPeopleRoutes } from "./people.ts";
import { createRouting, type RoutePolicy } from "./routing.ts";
import { registerSiteRoutes, type SiteRouteOptions } from "./site.ts";

export type { AdminOptions, RoutePolicy } from "./routing.ts";

/** Everything under /api/admin. Each route has to state the action that guards it. */
export function createAdminRoutes(
  options: SiteRouteOptions &
    BackupRouteOptions &
    ContentRouteOptions &
    HealthRouteOptions &
    OverviewRouteOptions &
    DomainRouteOptions,
): {
  app: Hono;
  policies: RoutePolicy[];
} {
  const routing = createRouting(options);
  registerOverviewRoutes(routing, options);
  registerEntryRoutes(routing, options);
  registerMediaRoutes(routing, options);
  registerSiteRoutes(routing, options);
  registerBackupRoutes(routing, options);
  registerContentRoutes(routing, options);
  registerPeopleRoutes(routing, options);
  registerHealthRoutes(routing, options);
  registerDomainRoutes(routing, options);
  return { app: routing.app, policies: routing.policies };
}
