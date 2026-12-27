export const NATIVE_VOLUMES = {
  odoo: { db: { claim: "odoo-pg-pvc", size: "2Gi" } },
  wordpress: { db: { claim: "wordpress-db-pvc", size: "2Gi" }, web: { claim: "wordpress-web-pvc", size: "10Gi" } },
  nextcloud: { db: { claim: "nextcloud-db-pvc", size: "2Gi" }, web: { claim: "nextcloud-web-pvc", size: "10Gi" } },
  palworld: { data: { claim: "palworld-data", size: "20Gi" } },
} as const;
