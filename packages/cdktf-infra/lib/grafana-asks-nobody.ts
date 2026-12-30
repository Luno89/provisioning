export const GRAFANA_ASKS_NOBODY = ["reporting_enabled", "check_for_updates", "check_for_plugin_updates"]
  .map((setting) => ({ name: `grafana.grafana\\.ini.analytics.${setting}`, value: "false" }));
