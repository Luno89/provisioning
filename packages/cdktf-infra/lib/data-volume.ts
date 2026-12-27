import { PersistentVolumeClaim, type Construct, type Namespace } from "./native-app.js";

export function dataVolume(scope: Construct, ns: Namespace, name: string, size: string): PersistentVolumeClaim {
  return new PersistentVolumeClaim(scope, "data-pvc", {
    metadata: { name, namespace: ns.metadata.name },
    spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage: size } } },
    waitUntilBound: false,
  });
}
