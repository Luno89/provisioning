import path from "node:path";
import { Construct } from "constructs";
import type { IResolvable } from "cdktf";
import { Secret } from "../.gen/providers/kubernetes/secret/index.js";
import type {
  DeploymentSpecTemplateSpecContainer,
  DeploymentSpecTemplateSpecContainerEnv,
  DeploymentSpecTemplateSpecContainerVolumeMount,
  DeploymentSpecTemplateSpecInitContainer,
  DeploymentSpecTemplateSpecVolume,
} from "../.gen/providers/kubernetes/deployment/index.js";

export interface SignInEnvEntry {
  readonly name: string;
  readonly secretKey?: string | undefined;
  readonly value?: string | undefined;
}

export interface SignInMountEntry {
  readonly secretKey: string;
  readonly path: string;
  readonly mode: "mount" | "seed";
}

export interface SignInBundle {
  readonly secretName: string;
  readonly secretData: Record<string, string>;
  readonly env: readonly SignInEnvEntry[];
  readonly mounts: readonly SignInMountEntry[];
}

export interface SignInPod {
  container?: DeploymentSpecTemplateSpecContainer[] | IResolvable;
  initContainer?: DeploymentSpecTemplateSpecInitContainer[] | IResolvable;
  volume?: DeploymentSpecTemplateSpecVolume[] | IResolvable;
}

function listOf<T>(list: T[] | IResolvable | undefined, what: string): T[] {
  if (list === undefined) return [];
  if (Array.isArray(list)) return list;
  throw new Error(`the pod's ${what} is a Terraform token, so sign-in cannot be added to it`);
}

function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} must be a JSON object`);
  return value as Record<string, unknown>;
}

export function signInBundleFrom(raw: unknown): SignInBundle {
  const obj = recordOf(raw, "APP_SIGN_IN_JSON");
  if (typeof obj.secretName !== "string" || !obj.secretName.trim()) {
    throw new Error("APP_SIGN_IN_JSON.secretName must be a non-empty string");
  }
  const dataObj = recordOf(obj.secretData, "APP_SIGN_IN_JSON.secretData");
  const secretData: Record<string, string> = {};
  for (const [k, v] of Object.entries(dataObj)) {
    if (typeof v !== "string") throw new Error(`APP_SIGN_IN_JSON.secretData.${k} must be a string`);
    secretData[k] = v;
  }
  const envList = Array.isArray(obj.env) ? obj.env : [];
  const env: SignInEnvEntry[] = envList.map((entry, idx) => {
    const e = recordOf(entry, `APP_SIGN_IN_JSON.env[${idx}]`);
    if (typeof e.name !== "string" || !e.name) throw new Error(`APP_SIGN_IN_JSON.env[${idx}].name must be a string`);
    return {
      name: e.name,
      ...(typeof e.secretKey === "string" ? { secretKey: e.secretKey } : {}),
      ...(typeof e.value === "string" ? { value: e.value } : {}),
    };
  });
  const mountList = Array.isArray(obj.mounts) ? obj.mounts : [];
  const mounts: SignInMountEntry[] = mountList.map((entry, idx) => {
    const m = recordOf(entry, `APP_SIGN_IN_JSON.mounts[${idx}]`);
    if (typeof m.secretKey !== "string" || typeof m.path !== "string" || (m.mode !== "mount" && m.mode !== "seed")) {
      throw new Error(`APP_SIGN_IN_JSON.mounts[${idx}] must have secretKey, path, and mode ("mount" | "seed")`);
    }
    return { secretKey: m.secretKey, path: m.path, mode: m.mode };
  });
  return { secretName: obj.secretName.trim(), secretData, env, mounts };
}

export class SignIn {
  static apply(
    scope: Construct,
    namespace: string,
    podSpec: SignInPod,
    bundle: SignInBundle | undefined,
    containerName?: string,
  ): void {
    if (!bundle) return;

    const secret = new Secret(scope, "app-sign-in-secret", {
      metadata: {
        name: bundle.secretName,
        namespace,
      },
      data: bundle.secretData,
      type: "Opaque",
    });

    const containers = listOf(podSpec.container, "containers");
    const targetIdx = containerName
      ? containers.findIndex((c) => c.name === containerName)
      : 0;
    if (targetIdx < 0 || !containers[targetIdx]) {
      throw new Error(`sign-in target container "${containerName ?? "0"}" was not found in pod`);
    }

    const target = containers[targetIdx];
    const addedEnv: DeploymentSpecTemplateSpecContainerEnv[] = bundle.env.map((entry) =>
      entry.secretKey
        ? {
            name: entry.name,
            valueFrom: {
              secretKeyRef: {
                name: secret.metadata.name,
                key: entry.secretKey,
              },
            },
          }
        : { name: entry.name, value: entry.value ?? "" },
    );
    const existingEnv = listOf(target.env, "env");

    const mountGroups = new Map<string, { mode: "mount" | "seed"; items: Array<{ key: string; path: string }> }>();
    for (const mount of bundle.mounts) {
      const dir = path.posix.dirname(mount.path);
      const base = path.posix.basename(mount.path);
      const groupKey = `${mount.mode}:${dir}`;
      const existing = mountGroups.get(groupKey);
      if (existing) existing.items.push({ key: mount.secretKey, path: base });
      else mountGroups.set(groupKey, { mode: mount.mode, items: [{ key: mount.secretKey, path: base }] });
    }

    const volumes = listOf(podSpec.volume, "volumes");
    const volumeMounts = listOf(target.volumeMount, "volumeMounts");
    const initContainers = listOf(podSpec.initContainer, "initContainers");

    let idx = 0;
    for (const [groupKey, group] of mountGroups) {
      const dir = groupKey.slice(groupKey.indexOf(":") + 1);
      const volName = `sign-in-${idx}`;
      idx += 1;
      if (group.mode === "mount") {
        volumes.push({
          name: volName,
          secret: {
            secretName: secret.metadata.name,
            items: group.items,
          },
        });
        volumeMounts.push({
          name: volName,
          mountPath: dir,
          readOnly: true,
        });
      } else {
        const srcVol = `${volName}-src`;
        volumes.push(
          {
            name: srcVol,
            secret: {
              secretName: secret.metadata.name,
              items: group.items,
            },
          },
          {
            name: volName,
            emptyDir: {},
          },
        );
        volumeMounts.push({
          name: volName,
          mountPath: dir,
        });
        const copyLines = group.items.map(
          (item) => `[ -f /target/${JSON.stringify(item.path)} ] || cp /src/${JSON.stringify(item.path)} /target/${JSON.stringify(item.path)}`,
        );
        initContainers.push({
          name: `seed-${volName}`,
          image: "alpine:3.20",
          command: ["sh", "-c", copyLines.join(" && ")],
          volumeMount: [
            { name: srcVol, mountPath: "/src", readOnly: true },
            { name: volName, mountPath: "/target" },
          ],
        });
      }
    }

    const updatedTarget: DeploymentSpecTemplateSpecContainer = {
      ...target,
      env: [...existingEnv, ...addedEnv],
      ...(volumeMounts.length > 0 ? { volumeMount: volumeMounts } : {}),
    };
    const nextContainers = [...containers];
    nextContainers[targetIdx] = updatedTarget;
    podSpec.container = nextContainers;
    if (volumes.length > 0) podSpec.volume = volumes;
    if (initContainers.length > 0) podSpec.initContainer = initContainers;
  }
}
