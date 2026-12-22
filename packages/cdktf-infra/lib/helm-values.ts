/**
 * Values for a helm Release, ready for CDKTF.
 *
 * The string a Release's values attribute holds is template-expanded by Terraform before the
 * helm provider ever sees it. A chart value that must reach the workload as a literal ${...}
 * (Loki's -config.expand-env reads its store's sign-in from its own environment this way) would
 * otherwise be read as a Terraform reference and fail the plan with "Invalid reference".
 * Writing $${ in the file is Terraform's escape: it renders back to the single ${ the chart
 * wants. A $ that names no Terraform expression (the $( in the commands the store's bucket job
 * runs) is left alone, since Terraform leaves it alone too.
 */
export const helmValues = (values: unknown): string[] => [JSON.stringify(values).replaceAll("${", () => "$${")];
