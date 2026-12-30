import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTACTS_NOBODY } from "./contacts-nobody.js";

const read = (file: string): unknown => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));

describe("the settings that keep Terraform and CDKTF from contacting anyone", () => {
  it("turn off HashiCorp's telemetry and update check, CDKTF's version check and npm's", () => {
    expect(CONTACTS_NOBODY).toEqual({ CHECKPOINT_DISABLE: "1", DISABLE_VERSION_CHECK: "true", npm_config_update_notifier: "false" });
  });

  it("hold for every CDKTF command this package offers by hand", () => {
    const { scripts } = read("package.json") as { scripts: Record<string, string> };
    const running = Object.entries(scripts).filter(([, script]) => /\bcdktf (get|synth|deploy|destroy|diff)\b/.test(script));
    expect(running.map(([name]) => name)).toEqual(["get", "synth"]);
    for (const [name, script] of running) expect(script, name).toContain("cdktf-bindings.sh && contacts_nobody && cdktf ");
  });
});
