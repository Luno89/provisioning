import { Testing } from "cdktf";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { TraefikApp } from "./traefik.js";

beforeEach(() => { vi.stubEnv("APP_SERVICE_TYPE", "NodePort"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("Traefik, which every app's address goes through", () => {
  it("says the CPU and memory it needs, so a machine busy setting Koala up still gives it its share and every app keeps answering", () => {
    const synthed = JSON.parse(Testing.synthScope((scope) => { new TraefikApp(scope, "traefik", {}); })) as { resource: { helm_release: Record<string, { values: string[] }> } };
    const values = JSON.parse(Object.values(synthed.resource.helm_release)[0]!.values[0]!) as { resources?: { requests?: { cpu?: string; memory?: string } } };
    expect(values.resources?.requests).toEqual({ cpu: expect.any(String) as unknown, memory: expect.any(String) as unknown });
  });
});
