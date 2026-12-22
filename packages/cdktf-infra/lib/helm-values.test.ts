import { describe, expect, it } from "vitest";
import { helmValues } from "./helm-values.js";

describe("the values a helm Release carries", () => {
  it("reach the chart as the literal ${...} the chart expands at its own time, not as a reference Terraform reads at plan time", () => {
    expect(helmValues({ rootUser: "${LOKI_STORE_USER}", extra: "$(cat /tmp/x)" })).toEqual(
      ['{"rootUser":"$${LOKI_STORE_USER}","extra":"$(cat /tmp/x)"}'],
    );
  });

  it("leave values that name no variable exactly as they were serialized, so an unchanged stack plans no change", () => {
    expect(helmValues({ replicas: 1, cpu: "250m" })).toEqual(['{"replicas":1,"cpu":"250m"}']);
  });
});
