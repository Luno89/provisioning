export const NATIVE_VOLUME_SIZES = {
  odoo: { db: "2Gi" },
  wordpress: { db: "2Gi" },
  nextcloud: { db: "2Gi", web: "10Gi" },
  palworld: { data: "20Gi" },
} as const;
