import { K3S_JOURNAL, K3S_RESET, K3S_UNINSTALL } from '../machine-cluster.js';

export const K3S_CONFIG = '/etc/rancher/k3s/config.yaml';
export const K3S_NODE_PORTS_FILE = '/etc/rancher/k3s/config.yaml.d/koala-node-ports.yaml';
export const K3S_MEMORY_FILE = '/etc/rancher/k3s/config.yaml.d/koala-memory.yaml';
export const K3S_REGISTRIES = '/etc/rancher/k3s/registries.yaml';
export const K3S_FIREWALL = '/usr/local/lib/koala/k3s-firewall.sh';
export const K3S_FIREWALL_DROPIN = '/etc/systemd/system/k3s.service.d/koala-firewall.conf';
export const K3S_SUDOERS = '/etc/sudoers.d/koala-k3s';
export const K3S_UNIT = '/etc/systemd/system/k3s.service';
export const NVIDIA_CDI_MARKER = '/etc/koala/nvidia-cdi';
export const BUBBLEWRAP_MARKER = '/etc/koala/bubblewrap';
export const K3S_INOTIFY = '/etc/sysctl.d/90-koala-inotify.conf';

export const INOTIFY_LEAST = { 'fs.inotify.max_user_instances': 512, 'fs.inotify.max_user_watches': 524288 } as const;

export type InotifyKey = keyof typeof INOTIFY_LEAST;

export const inotifyProcFile = (key: InotifyKey): string => `/proc/sys/${key.replaceAll('.', '/')}`;

export const inotifyConf = (limits: Readonly<Record<InotifyKey, number>>): string =>
  (Object.keys(INOTIFY_LEAST) as InotifyKey[]).map((key) => `${key} = ${limits[key]}\n`).join('');

export const K3S_NODE_PORTS = 'kube-proxy-arg+:\n  - nodeport-addresses=127.0.0.1/32,100.64.0.0/10\n';

export const k3sConfig = (meshIp: string, group: string): string =>
  `disable:\n  - traefik\n  - servicelb\ntls-san:\n  - ${meshIp}\nwrite-kubeconfig-mode: "0640"\nwrite-kubeconfig-group: ${group}\n`;

const KIB_PER_MIB = 1024;
const LEAST_RESERVED_MIB = 2048;
const RESERVED_SHARE = 0.15;

const MAX_RESERVED_SHARE = 0.5;

export const k3sMemoryReserved = (totalKiB: number): string => {
  const totalMiB = totalKiB / KIB_PER_MIB;
  const reserved = Math.min(Math.floor(totalMiB * MAX_RESERVED_SHARE), Math.max(LEAST_RESERVED_MIB, Math.floor(totalMiB * RESERVED_SHARE)));
  return `kubelet-arg+:\n  - system-reserved=memory=${reserved}Mi\n`;
};

const mirrorEntry = (registry: string, endpoint: string): string => `  "${registry}":\n    endpoint:\n      - "${endpoint}"\n`;

export function withMirror(now: string | undefined, registry: string, endpoint = `http://${registry}`): string | undefined {
  if (!registry) return now;
  if (now?.includes(`"${registry}":`)) return now;
  if (now !== undefined && /^mirrors:.*$/m.test(now)) return now.replace(/^mirrors:.*\n?/m, (line) => `${line.endsWith('\n') ? line : `${line}\n`}${mirrorEntry(registry, endpoint)}`);
  const before = now === undefined || now === '' ? '' : now.endsWith('\n') ? now : `${now}\n`;
  return `${before}mirrors:\n${mirrorEntry(registry, endpoint)}`;
}

export interface RuleTools {
  systemctl: string;
  journalctl: string;
}

export const sudoCommands = ({ systemctl, journalctl }: RuleTools): string[] =>
  [`${systemctl} start k3s`, `${systemctl} stop k3s`, '/usr/local/bin/k3s-killall.sh', K3S_UNINSTALL, K3S_RESET, `${journalctl} ${K3S_JOURNAL.join(' ')}`];

export const sudoRule = (user: string, tools: RuleTools): string =>
  `${user} ALL=(root) NOPASSWD: ${sudoCommands(tools).join(', ')}\n`;

export const K3S_FIREWALL_SCRIPT = `#!/bin/sh
set -e
for tables in iptables ip6tables; do
  command -v "$tables" >/dev/null 2>&1 || continue
  "$tables" -N KOALA-MACHINE 2>/dev/null || "$tables" -F KOALA-MACHINE
  "$tables" -A KOALA-MACHINE -i lo -j RETURN
  "$tables" -A KOALA-MACHINE -i tailscale0 -j RETURN
  [ "$tables" = iptables ] && "$tables" -A KOALA-MACHINE -s 10.42.0.0/16 -j RETURN
  "$tables" -A KOALA-MACHINE -j DROP
  "$tables" -C INPUT -p tcp -m multiport --dports 6443,10250 -j KOALA-MACHINE 2>/dev/null || "$tables" -I INPUT -p tcp -m multiport --dports 6443,10250 -j KOALA-MACHINE
done
`;

export const K3S_FIREWALL_UNIT = `[Service]\nExecStartPre=${K3S_FIREWALL}\n`;

export const MACHINE_UNINSTALL_SCRIPT = `#!/bin/sh
[ -x /usr/local/bin/k3s-uninstall.sh ] && /usr/local/bin/k3s-uninstall.sh
for tables in iptables ip6tables; do
  command -v "$tables" >/dev/null 2>&1 || continue
  while "$tables" -D INPUT -p tcp -m multiport --dports 6443,10250 -j KOALA-MACHINE 2>/dev/null; do :; done
  "$tables" -F KOALA-MACHINE 2>/dev/null && "$tables" -X KOALA-MACHINE 2>/dev/null
done
rm -rf ${K3S_FIREWALL_DROPIN} /etc/koala/machine-k3s ${K3S_FIREWALL} ${K3S_SUDOERS} ${K3S_INOTIFY}
if [ -f ${NVIDIA_CDI_MARKER} ]; then
  systemctl disable --now nvidia-cdi-refresh.path
  case "$(cat ${NVIDIA_CDI_MARKER})" in
    apt) apt-get remove -y nvidia-container-toolkit nvidia-container-toolkit-base libnvidia-container-tools libnvidia-container1 && rm -f /etc/apt/sources.list.d/koala-nvidia-container-toolkit.list /usr/share/keyrings/koala-nvidia-container-toolkit.asc ;;
    dnf) dnf remove -y nvidia-container-toolkit nvidia-container-toolkit-base libnvidia-container-tools libnvidia-container1 && rm -f /etc/yum.repos.d/koala-nvidia-container-toolkit.repo /etc/pki/rpm-gpg/KOALA-NVIDIA-CONTAINER-TOOLKIT ;;
  esac
  rm -f ${NVIDIA_CDI_MARKER} /var/run/cdi/nvidia.yaml
fi
if [ -f ${BUBBLEWRAP_MARKER} ]; then
  rpm -e bubblewrap 2>/dev/null || dpkg -r bubblewrap 2>/dev/null || echo "bubblewrap stays: something else here needs it"
  rm -f ${BUBBLEWRAP_MARKER}
fi
systemctl daemon-reload
rm -f ${K3S_RESET} ${K3S_UNINSTALL}
`;

export const MACHINE_K3S_RESET_SCRIPT = `#!/bin/sh
set -e
systemctl stop k3s
/usr/local/bin/k3s-killall.sh
rm -rf /var/lib/rancher/k3s /var/lib/kubelet /run/k3s /run/flannel /etc/rancher/k3s/k3s.yaml /etc/rancher/node
`;
