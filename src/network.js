import os from 'node:os';
import { execFileSync } from 'node:child_process';

function isTailscaleIp(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^(0|[1-9]\d{0,2})$/.test(p))) return false;
  const nums = parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) return false;
  // 100.64.0.0/10 (Tailscale CGNAT range)
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

function getTailscaleStatus() {
  const bins = [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
  ];
  for (const bin of bins) {
    try {
      const out = execFileSync(bin, ['status', '--json'], {
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
      });
      const parsed = JSON.parse(out);
      const self = parsed?.Self || {};
      const dnsName = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : null;
      const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((ip) => !ip.includes(':')) : [];
      return {
        connected: parsed?.BackendState === 'Running',
        dnsName,
        ip: ips[0] || null,
        hostName: self.HostName || null,
      };
    } catch {
      // try next binary
    }
  }
  return { connected: false, dnsName: null, ip: null, hostName: null };
}

export function getNetworkInfo(port, host = '127.0.0.1') {
  const ifaces = os.networkInterfaces();
  let tailscaleIp = null;
  const lanIps = [];

  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (isTailscaleIp(addr.address)) {
        tailscaleIp = addr.address;
      } else {
        lanIps.push(addr.address);
      }
    }
  }

  const tsStatus = getTailscaleStatus();
  if (!tailscaleIp && tsStatus.ip) tailscaleIp = tsStatus.ip;

  const urls = {
    local: `http://127.0.0.1:${port}`,
    tailscaleIp: tailscaleIp ? `http://${tailscaleIp}:${port}` : null,
    tailscaleDns: tsStatus.dnsName ? `http://${tsStatus.dnsName}:${port}` : null,
    lan: lanIps[0] ? `http://${lanIps[0]}:${port}` : null,
  };

  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  // Best URL for smartphone access (prefer Tailscale MagicDNS > Tailscale IP > LAN > Local when network-exposed)
  const mobileUrl = isLoopback ? urls.local : (urls.tailscaleDns || urls.tailscaleIp || urls.lan || urls.local);

  return {
    host,
    port,
    hostname: os.hostname(),
    tailscale: {
      available: Boolean(tailscaleIp || tsStatus.connected),
      ip: tailscaleIp,
      dnsName: tsStatus.dnsName,
    },
    lanIps,
    urls,
    mobileUrl,
  };
}
