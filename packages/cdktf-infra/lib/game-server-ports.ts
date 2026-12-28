import { Construct } from "constructs";
import { Service } from "../.gen/providers/kubernetes/service/index.js";

export interface GamePort {
  readonly port: number;
  readonly protocol: "TCP" | "UDP";
  readonly name: string;
  readonly exposeOnHost?: boolean;
}

export interface ContainerPortSpec {
  readonly name: string;
  readonly containerPort: number;
  readonly protocol: string;
  readonly hostPort?: number;
}

export function buildGameContainerPorts(ports: readonly GamePort[]): ContainerPortSpec[] {
  return ports.map((p) => ({
    name: p.name,
    containerPort: p.port,
    protocol: p.protocol,
    ...(p.exposeOnHost ? { hostPort: p.port } : {}),
  }));
}

export interface GameServiceConfig {
  readonly namespace: string;
  readonly serviceName: string;
  readonly selector: Record<string, string>;
  readonly ports: readonly GamePort[];
}

export function createGameServerService(
  scope: Construct,
  id: string,
  config: GameServiceConfig,
): Service {
  const tcpPorts = config.ports.filter((p) => p.protocol === "TCP");
  if (tcpPorts.length === 0) {
    throw new Error(
      `createGameServerService(${config.serviceName}): no TCP ports — a game server needs at ` +
        `least one TCP control port for the health probe to target.`,
    );
  }

  return new Service(scope, id, {
    metadata: {
      name: config.serviceName,
      namespace: config.namespace,
    },
    spec: {
      type: "ClusterIP",
      selector: config.selector,
      port: tcpPorts.map((p) => ({
        name: p.name,
        port: p.port,
        targetPort: String(p.port),
      })),
    },
    waitForLoadBalancer: false,
  });
}
