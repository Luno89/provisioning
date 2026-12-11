import { chartRepositoryFor } from "@koala/provision/chart-sources";

export const chartRepository = (pinned: string): string => {
  const sources = process.env.CHART_SOURCES;
  return chartRepositoryFor(pinned, sources === "" ? undefined : sources);
};
