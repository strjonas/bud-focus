// Every Bud permission an assistant can hold, in consent order.
export const SCOPES = {
  "focus:read": "See your focus sessions, profiles and devices",
  "focus:schedule": "Start focus blocks on your devices",
  "focus:manage":
    "Edit profiles, make short exceptions, and change or end blocks after considering your reason",
  "devices:add":
    "Create one-time setup links so you can add your phone or computer",
  "integration:test": "Save a harmless connection-test receipt",
  offline_access: "Stay connected without asking you again",
} as const;
export type Scope = keyof typeof SCOPES;
export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];
// What a resource advertises to clients so they request it at connection.
export const REQUESTED_SCOPES = ALL_SCOPES.filter((s) => s !== "offline_access");
