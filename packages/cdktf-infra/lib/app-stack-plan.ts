export const NATIVE_ONLY_APPS: readonly string[] = [
  "odoo", "vllm", "tabbyapi", "radiance", "palworld", "minio", "verdaccio", "homeassistant", "searxng", "crawl4ai", "openwebui",
  "hermes", "jellyfin", "plex", "navidrome", "kavita", "immich", "papra", "gitapp",
];

export type AppStackPlan = { purpose: "destroy" } | { purpose: "deploy"; appType: string; strategy: string };

export function appStackPlan(env: Readonly<Record<string, string | undefined>>): AppStackPlan {
  const purpose = env.APP_STACK_PURPOSE?.trim() || "deploy";
  if (purpose !== "deploy" && purpose !== "destroy") throw new Error(`APP_STACK_PURPOSE is ${purpose}; an app's stack is synthesised to deploy or to destroy`);
  if (purpose === "destroy") return { purpose };
  const appType = env.APP_TYPE?.trim();
  if (!appType) throw new Error("an app's stack is told which app it deploys, in APP_TYPE, and it was not");
  return { purpose, appType, strategy: NATIVE_ONLY_APPS.includes(appType) ? "native" : env.DEPLOYMENT_STRATEGY || "helm" };
}
