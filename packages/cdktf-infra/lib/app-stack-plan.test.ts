import { describe, expect, it } from "vitest";
import { appStackPlan, NATIVE_ONLY_APPS } from "./app-stack-plan.js";

describe("what an app's stack is asked to do", () => {
  it("deploys unless it is told to destroy, and names the app it deploys", () => {
    expect(appStackPlan({ APP_TYPE: "wordpress" })).toEqual({ purpose: "deploy", appType: "wordpress", strategy: "helm" });
    expect(appStackPlan({ APP_TYPE: " wordpress ", APP_STACK_PURPOSE: " deploy ", DEPLOYMENT_STRATEGY: "native" })).toEqual({ purpose: "deploy", appType: "wordpress", strategy: "native" });
  });

  it("destroys without needing to know which app it was", () => {
    expect(appStackPlan({ APP_STACK_PURPOSE: "destroy" })).toEqual({ purpose: "destroy" });
  });

  it("refuses a purpose that is neither, and a deploy that does not say which app", () => {
    expect(() => appStackPlan({ APP_TYPE: "wordpress", APP_STACK_PURPOSE: "plan" })).toThrow(/APP_STACK_PURPOSE is plan/);
    expect(() => appStackPlan({})).toThrow(/APP_TYPE/);
    expect(() => appStackPlan({ APP_TYPE: "  " })).toThrow(/APP_TYPE/);
  });

  it("deploys the apps that only have a native construct natively, whatever strategy was asked for", () => {
    for (const appType of NATIVE_ONLY_APPS) expect(appStackPlan({ APP_TYPE: appType, DEPLOYMENT_STRATEGY: "helm" })).toMatchObject({ strategy: "native" });
    expect(appStackPlan({ APP_TYPE: "wordpress", DEPLOYMENT_STRATEGY: "helm" })).toMatchObject({ strategy: "helm" });
  });
});
