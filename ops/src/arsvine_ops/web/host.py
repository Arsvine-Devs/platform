"""Install the self-hosted Web runtime using root-owned systemd and nft configuration."""

import grp
import json
import os
import pwd
import re
import secrets
import ssl
import stat
import subprocess
import tempfile
from pathlib import Path

from .artifacts import runtime_archive
from .registry import (
    CADDY_METRICS_PORT,
    CONFIG,
    ENVIRONMENTS,
    GATEWAY_STATE,
    GRAFANA_PORT,
    LOCAL_SERVICES,
    NODE_METRICS_PORT,
    ORIGIN_CA,
    ORIGIN_ONLY,
    ORIGIN_PORT,
    PROMETHEUS_PORT,
    STATE,
    TUNNEL_METRICS_PORT,
    caddy_observed_config,
    caddyfile,
)

LIBEXEC = Path("/usr/local/libexec/arsvine-ops")
WEB_RUNTIME = LIBEXEC / "web.pyz"
UNITS = Path("/etc/systemd/system")
CONTROLLER = "ars-web-controller"
GATEWAY = "ars-web-gateway"
TUNNEL = "ars-web-tunnel"
CONSOLE = "ars-web-console"
OBSERVER = "ars-web-observe"
METRICS = "ars-web-metrics"
GRAFANA = "ars-web-grafana"
FIREWALL = "arsvine_web"
PUBLIC_ORIGIN_SITES = ("realm", "ripple", "console", "auth", "content")


def media_group(environment):
    return "ars-web-media-" + ("live" if environment == "production" else "pr")


RESTRICTIONS = """NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ProtectKernelLogs=true
RestrictSUIDSGID=true
RestrictNamespaces=true
CapabilityBoundingSet=
LimitCORE=0
"""


def run(*args, **options):
    return subprocess.run(args, check=True, **options)


def ensure_release_authority(unit: str, *, controller_uid: int, controller_gid: int) -> None:
    try:
        run("/usr/bin/systemctl", "is-active", "--quiet", "polkit.service", timeout=10)
    except subprocess.CalledProcessError:
        # A fresh package install can load D-Bus policy before the polkitd user exists.
        run("/usr/bin/systemctl", "reload", "dbus.service", timeout=25)
        run("/usr/bin/systemctl", "start", "polkit.service", timeout=30)
    # Only trusted callers can supply action details. Check a process running as the controller.
    with subprocess.Popen(
        ["/usr/bin/sleep", "15"], user=controller_uid, group=controller_gid, extra_groups=()
    ) as subject:
        try:
            # proc stat field 22 is the start time. The command name may contain spaces.
            attributes = Path(f"/proc/{subject.pid}/stat").read_text(encoding="ascii")
            start = attributes.rsplit(")", 1)[1].split()[19]
            run(
                "/usr/bin/pkcheck",
                "--action-id",
                "org.freedesktop.systemd1.manage-units",
                "--process",
                f"{subject.pid},{start},{controller_uid}",
                "--detail",
                "unit",
                unit,
                "--detail",
                "verb",
                "restart",
                timeout=10,
            )
        except subprocess.SubprocessError as error:
            raise ValueError("Polkit did not authorize the Web release controller") from error
        finally:
            subject.terminate()


def check_ports(sites):
    owners = {
        ORIGIN_PORT: "arsvine-web-gateway.service",
        CADDY_METRICS_PORT: "arsvine-web-gateway.service",
        PROMETHEUS_PORT: "arsvine-web-prometheus.service",
        NODE_METRICS_PORT: "arsvine-web-node-exporter.service",
        GRAFANA_PORT: "arsvine-web-grafana.service",
        TUNNEL_METRICS_PORT: "arsvine-web-tunnel.service",
    }
    owners.update(
        (target.port, f"arsvine-web-{site.slot(environment)}.service")
        for site in sites.values()
        for environment, target in site.targets.items()
        if target.port is not None
    )
    sockets = run("/usr/bin/ss", "-H", "-ltnp", capture_output=True, text=True)
    for line in sockets.stdout.splitlines():
        columns = line.split(maxsplit=5)
        if len(columns) < 5:
            continue
        port = columns[3].rsplit(":", 1)[-1]
        if not port.isdecimal() or int(port) not in owners:
            continue
        processes = re.findall(r"\bpid=(\d+)\b", columns[5]) if len(columns) >= 6 else []
        unit = owners[int(port)]
        if not processes or any(not unit_owns_process(unit, pid) for pid in processes):
            raise ValueError(f"Origin TCP port {port} is already in use")


def unit_owns_process(unit, pid):
    try:
        cgroups = Path(f"/proc/{pid}/cgroup").read_text(encoding="ascii")
    except OSError:
        return False
    return any(unit in line.rsplit(":", 1)[-1].split("/") for line in cgroups.splitlines())


def write(path, content, mode=0o644, group=0):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        pending = Path(temporary.name)
        try:
            temporary.write(content.encode() if isinstance(content, str) else content)
            temporary.flush()
            os.fchown(temporary.fileno(), 0, group)
            os.fchmod(temporary.fileno(), mode)
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


def directory(path, mode, *, owner=0, group=0):
    path.mkdir(parents=True, exist_ok=True)
    if path.is_symlink() or not path.is_dir():
        raise ValueError(f"Unsafe runtime directory {path}")
    os.chown(path, owner, group)
    path.chmod(mode)


def provision_media_roots() -> None:
    root = STATE / "media"
    directory(root, 0o711)
    for environment in ENVIRONMENTS:
        media = root / environment
        directory(media, 0o711)
        directory(media / "public", 0o2750, group=grp.getgrnam(media_group(environment)).gr_gid)


def provision_access_log(path, *, owner, group):
    flags = os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    descriptor = os.open(path, flags, 0o600)
    try:
        attributes = os.fstat(descriptor)
        if not stat.S_ISREG(attributes.st_mode) or attributes.st_nlink != 1:
            raise ValueError(f"Unsafe access log file {path}")
        os.fchown(descriptor, owner, group)
        os.fchmod(descriptor, 0o640)
    finally:
        os.close(descriptor)


def pin_origin_ca(source: Path, destination: Path, *, gateway_uid: int) -> bool:
    descriptor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as stream:
        attributes = os.fstat(stream.fileno())
        if not stat.S_ISREG(attributes.st_mode) or attributes.st_uid != gateway_uid:
            raise ValueError("Caddy origin CA must be a regular file owned by the gateway")
        certificate = stream.read(32769)
    pem = certificate.strip()
    if (
        len(certificate) > 32768
        or not pem.startswith(b"-----BEGIN CERTIFICATE-----")
        or not pem.endswith(b"-----END CERTIFICATE-----")
        or pem.count(b"-----BEGIN ") != 1
    ):
        raise ValueError("Caddy origin CA must contain one public PEM certificate")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cadata=pem.decode("ascii"))
    if context.cert_store_stats()["x509_ca"] != 1:
        raise ValueError("Caddy origin certificate is not a CA")
    existing = None
    if not destination.is_symlink() and destination.is_file():
        existing = destination.read_bytes()
        mode = destination.stat()
        if (
            existing == certificate
            and mode.st_uid == 0
            and mode.st_gid == 0
            and stat.S_IMODE(mode.st_mode) == 0o644
        ):
            return False
    write(destination, certificate, mode=0o644)
    return existing != certificate


def system_user(user):
    try:
        return pwd.getpwnam(user)
    except KeyError:
        run(
            "/usr/sbin/useradd",
            "--system",
            "--user-group",
            "--no-create-home",
            "--shell",
            "/usr/sbin/nologin",
            user,
        )
        return pwd.getpwnam(user)


def firewall(sites, uid, *, origin_only=False):
    controller, gateway = uid(CONTROLLER), uid(GATEWAY)
    metrics = uid(METRICS)
    grafana = uid(GRAFANA)
    gateway_clients = {0, controller}
    if not origin_only:
        gateway_clients.add(uid(TUNNEL))
    app_uids = {
        uid(site.user(environment))
        for site in sites.values()
        if site.runtime == "node"
        for environment in site.targets
    }
    ports = {
        target.port for site in sites.values() for target in site.targets.values() if target.port
    }

    def nft_set(values):
        return "{ " + ", ".join(str(value) for value in sorted(values)) + " }"

    lines = [
        f"table inet {FIREWALL} {{",
        "  chain local_output {",
        "    type filter hook output priority 5; policy accept;",
        "    ct state established,related accept",
        f"    fib daddr type local tcp dport {ORIGIN_PORT} meta skuid != {nft_set(gateway_clients)} reject",
        f"    fib daddr type local tcp dport {PROMETHEUS_PORT} meta skuid != {nft_set({0, controller, grafana})} reject",
        f"    fib daddr type local tcp dport {nft_set({NODE_METRICS_PORT, CADDY_METRICS_PORT, TUNNEL_METRICS_PORT})} meta skuid != {nft_set({0, metrics})} reject",
    ]
    for site in sites.values():
        for environment in site.targets:
            peers = site.dependency_targets(sites, environment)
            if peers:
                peer_ports = nft_set({peer.port for peer in peers.values()})
                principal = uid(site.user(environment))
                lines.append(
                    f"    meta skuid {principal} ip daddr 127.0.0.1 tcp dport {peer_ports} accept"
                )
    if ports:
        lines.append(
            f"    fib daddr type local tcp dport {nft_set(ports)} meta skuid != {nft_set({0, controller, gateway})} reject"
        )
    if app_uids:
        members = f"meta skuid {nft_set(app_uids)}"
        # In addition to registered peers, tenants may reach the DNS stub and enrolled databases.
        lines.append(
            f"    {members} ip daddr 127.0.0.53 meta l4proto {{ tcp, udp }} th dport 53 accept"
        )
        for site in sites.values():
            if site.local_services:
                site_uids = nft_set({uid(site.user(environment)) for environment in site.targets})
                local_ports = nft_set({LOCAL_SERVICES[service] for service in site.local_services})
                lines.append(
                    f"    meta skuid {site_uids} ip daddr 127.0.0.1 tcp dport {local_ports} accept"
                )
        lines.extend(
            (
                f"    {members} fib daddr type local reject",
                f"    {members} ip daddr {{ 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4 }} reject",
                f"    {members} ip6 daddr {{ ::/128, ::1/128, fc00::/7, fe80::/10, ff00::/8 }} reject",
            )
        )
    lines.extend(
        (
            "  }",
            "  chain local_input {",
            "    type filter hook input priority -5; policy accept;",
            f'    iifname != "lo" tcp dport {nft_set({ORIGIN_PORT, PROMETHEUS_PORT, NODE_METRICS_PORT, CADDY_METRICS_PORT, GRAFANA_PORT, TUNNEL_METRICS_PORT, *ports})} drop',
            "  }",
            "}",
        )
    )
    return "\n".join(lines) + "\n"


def origin_environment(site, sites, environment):
    peers = site.dependency_targets(sites, environment)
    origins = {name: f"http://127.0.0.1:{peer.port}" for name, peer in peers.items()}
    lines = [f"ARS_WEB_INTERNAL_ORIGINS='{json.dumps(origins, separators=(',', ':'))}'"]
    if site.id in PUBLIC_ORIGIN_SITES:
        public = {
            name: f"https://{sites[name].targets[environment].hostname}"
            for name in PUBLIC_ORIGIN_SITES
            if name in sites and environment in sites[name].targets
        }
        lines.append(f"ARS_WEB_ORIGINS='{json.dumps(public, separators=(',', ':'))}'")
    if site.media == "realm":
        for name in ("auth", "content"):
            if name in peers:
                prefix = name.upper()
                lines.extend(
                    (
                        f"{prefix}_INTERNAL_ORIGIN={origins[name]}",
                        f"{prefix}_ORIGIN=https://{peers[name].hostname}",
                    )
                )
    return lines


def apply_firewall(configuration, *, validate=False):
    result = run("/usr/sbin/nft", "-j", "list", "tables", capture_output=True, text=True)
    tables = json.loads(result.stdout)["nftables"]
    exists = any(
        row.get("table", {}).get("name") == FIREWALL and row["table"]["family"] == "inet"
        for row in tables
    )
    batch = (f"delete table inet {FIREWALL}\n" if exists else "") + configuration
    options = ("-c",) if validate else ()
    run("/usr/sbin/nft", *options, "-f", "-", input=batch, text=True)


def node_unit(site, environment):
    target = site.targets[environment]
    slot = site.slot(environment)
    directory = site.directory(environment)
    account_groups = []
    extra = []
    inaccessible = [
        "/etc/vps-ops",
        "/var/lib/vps-ops",
        "/etc/wireguard",
        "/srv/vps-subscriptions",
        str(CONFIG),
        "/run/postgresql",
        "/run/redis",
        "/run/valkey",
        "/run/dbus",
        "/run/systemd/private",
        "/run/docker.sock",
        "/run/podman/podman.sock",
    ]
    if site.id == "console":
        account_groups.append(CONSOLE)
    else:
        inaccessible.append("/run/arsvine-web")
    if site.media == "realm":
        account_groups.append(media_group(environment))
    if site.id == "content":
        account_groups.append(media_group(environment))
        media = STATE / "media" / environment
        extra.append(f"ReadWritePaths={media}/content-private {media}/public/content")
    if account_groups:
        extra.append("SupplementaryGroups=" + " ".join(account_groups))
    extra_options = "\n".join(extra)
    hidden_paths = " ".join("-" + path for path in inaccessible)
    return f"""[Unit]
Description=Arsvine Web site {slot}
Requires=arsvine-web-guard.service
After=arsvine-web-guard.service network-online.target
ConditionPathIsDirectory={directory}/current

[Service]
User={site.user(environment)}
Slice=arsvine-web.slice
UMask=0077
WorkingDirectory={directory}/current
ExecStart=/usr/bin/node {directory}/current/entry.mjs
Environment=NODE_ENV=production HOSTNAME=127.0.0.1 HOST=127.0.0.1 PORT={target.port}
EnvironmentFile=-{CONFIG}/env/{slot}.env
EnvironmentFile={CONFIG}/run/{slot}.env
{extra_options}
StateDirectory=arsvine-web-{slot}
StateDirectoryMode=0700
MemoryHigh={site.memory_mib * 9 // 10}M
MemoryMax={site.memory_mib}M
TasksMax=80
CPUQuota=75%
SocketBindAllow=ipv4:tcp:{target.port}
SocketBindDeny=any
InaccessiblePaths={hidden_paths}
Restart=on-failure
RestartSec=3
TimeoutStopSec=10
{RESTRICTIONS}
[Install]
WantedBy=multi-user.target
"""


def shared_units(*, origin_only=False, github_enabled=False):
    credentials = (
        f"LoadCredential=github-token:{CONFIG}/credentials/github-token\n"
        if github_enabled and not origin_only
        else ""
    )
    mode = " --origin-only" if origin_only else ""
    units = {
        "arsvine-web.slice": """[Unit]
Description=Arsvine Web workload budget

[Slice]
CPUWeight=70
IOWeight=70
MemoryHigh=65%
MemoryMax=80%
TasksMax=450
""",
        "arsvine-web-guard.service": f"""[Unit]
Description=Arsvine Web local origin controls
After=nftables.service

[Service]
Type=oneshot
RemainAfterExit=true
ExecStart={WEB_RUNTIME} apply-firewall
ExecReload={WEB_RUNTIME} apply-firewall
CapabilityBoundingSet=CAP_NET_ADMIN
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
RestrictAddressFamilies=AF_UNIX AF_NETLINK

[Install]
WantedBy=multi-user.target
""",
        "arsvine-web-gateway.service": f"""[Unit]
Description=Arsvine Web gateway
Requires=arsvine-web-guard.service
After=arsvine-web-guard.service network-online.target

[Service]
User={GATEWAY}
SupplementaryGroups={media_group("production")} {media_group("preview")}
Slice=arsvine-web.slice
Type=notify
ExecStart=/usr/bin/caddy run --config {CONFIG}/gateway.json
ExecReload=/usr/bin/caddy reload --address unix//run/arsvine-web-gateway/admin.sock --config {CONFIG}/gateway.json
RuntimeDirectory=arsvine-web-gateway
RuntimeDirectoryMode=0700
StateDirectory=arsvine-web-gateway
StateDirectoryMode=0700
ReadWritePaths={STATE}/ingress
Environment=HOME={GATEWAY_STATE}
MemoryMax=180M
Restart=on-failure
{RESTRICTIONS}
[Install]
WantedBy=multi-user.target
""",
        "arsvine-web-tunnel.service": f"""[Unit]
Description=Arsvine Web Cloudflare Tunnel
Requires=arsvine-web-guard.service arsvine-web-gateway.service
Wants=network-online.target
After=arsvine-web-guard.service arsvine-web-gateway.service network-online.target
ConditionPathExists={ORIGIN_CA}

[Service]
User={TUNNEL}
Slice=arsvine-web.slice
LoadCredential=tunnel-token:{CONFIG}/credentials/tunnel-token
ExecStart=/usr/bin/cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:{TUNNEL_METRICS_PORT} run --token-file %d/tunnel-token
MemoryMax=180M
Restart=on-failure
RestartSec=4
{RESTRICTIONS}
[Install]
WantedBy=multi-user.target
""",
        "arsvine-web-controller.socket": f"""[Unit]
Description=Private Arsvine Web controller socket

[Socket]
ListenStream=/run/arsvine-web/control.sock
SocketUser={CONTROLLER}
SocketGroup={CONSOLE}
SocketMode=0660
DirectoryMode=0755
RemoveOnStop=true

[Install]
WantedBy=sockets.target
""",
        "arsvine-web-controller.service": f"""[Unit]
Description=Arsvine Web release controller
Requires=arsvine-web-guard.service
After=arsvine-web-guard.service network-online.target

[Service]
User={CONTROLLER}
SupplementaryGroups={OBSERVER}
Slice=arsvine-web.slice
UMask=0077
{credentials}ExecStart={WEB_RUNTIME} serve{mode}
ReadWritePaths={STATE}
MemoryMax=192M
Restart=on-failure
RestartSec=3
{RESTRICTIONS}
""",
    }
    if origin_only:
        units.pop("arsvine-web-tunnel.service")
    return units


def observation_config(*, origin_only: bool) -> str:
    jobs = {
        "host": NODE_METRICS_PORT,
        "gateway": CADDY_METRICS_PORT,
    }
    if not origin_only:
        jobs["tunnel"] = TUNNEL_METRICS_PORT
    lines = ["global:", "  scrape_interval: 30s", "  scrape_timeout: 4s", "scrape_configs:"]
    for name, port in jobs.items():
        lines.extend(
            (
                f"  - job_name: {name}",
                "    static_configs:",
                f'      - targets: ["127.0.0.1:{port}"]',
            )
        )
        if name == "gateway":
            lines.extend(
                (
                    "    metric_relabel_configs:",
                    "      - source_labels: [__name__, handler]",
                    "        regex: 'caddy_http_(requests_total|request_duration_seconds_(bucket|count));vars'",
                    "        action: keep",
                )
            )
    return "\n".join(lines) + "\n"


def observation_units():
    private = (
        "IPAddressDeny=any\nIPAddressAllow=localhost\nRestrictAddressFamilies=AF_UNIX AF_INET\n"
    )
    return {
        "arsvine-observation.slice": """[Unit]
Description=Arsvine observation workload

[Slice]
CPUWeight=30
IOWeight=30
MemoryHigh=420M
MemoryMax=512M
""",
        "arsvine-web-node-exporter.service": f"""[Unit]
Description=Arsvine host metrics

[Service]
DynamicUser=true
Slice=arsvine-observation.slice
ExecStart=/usr/bin/prometheus-node-exporter --web.listen-address=127.0.0.1:{NODE_METRICS_PORT} --collector.disable-defaults --collector.cpu --collector.meminfo --collector.filesystem --collector.loadavg
SocketBindAllow=ipv4:tcp:{NODE_METRICS_PORT}
SocketBindDeny=any
MemoryMax=64M
Restart=on-failure
{private}{RESTRICTIONS}
[Install]
WantedBy=multi-user.target
""",
        "arsvine-web-prometheus.service": f"""[Unit]
Description=Arsvine local metrics store
Requires=arsvine-web-guard.service
Wants=arsvine-web-node-exporter.service
After=arsvine-web-guard.service arsvine-web-node-exporter.service

[Service]
User={METRICS}
Slice=arsvine-observation.slice
ExecStart=/usr/bin/prometheus --config.file={CONFIG}/prometheus.yml --web.listen-address=127.0.0.1:{PROMETHEUS_PORT} --storage.tsdb.path=/var/lib/arsvine-web-metrics --storage.tsdb.retention.time=14d --storage.tsdb.retention.size=512MB
StateDirectory=arsvine-web-metrics
StateDirectoryMode=0700
SocketBindAllow=ipv4:tcp:{PROMETHEUS_PORT}
SocketBindDeny=any
MemoryMax=192M
Restart=on-failure
{private}{RESTRICTIONS}
[Install]
WantedBy=multi-user.target
""",
        "arsvine-web-grafana.service": f"""[Unit]
Description=Arsvine Grafana
Requires=arsvine-web-guard.service
Wants=arsvine-web-prometheus.service
After=arsvine-web-guard.service arsvine-web-prometheus.service

[Service]
User={GRAFANA}
Slice=arsvine-observation.slice
ExecStart=/usr/share/grafana/bin/grafana server --homepath=/usr/share/grafana --config={CONFIG}/grafana.ini cfg:default.paths.logs=/var/lib/arsvine-web-grafana/log
LoadCredential=admin-password:{CONFIG}/credentials/grafana-admin-password
StateDirectory=arsvine-web-grafana
StateDirectoryMode=0700
SocketBindAllow=ipv4:tcp:{GRAFANA_PORT}
SocketBindDeny=any
MemoryMax=256M
Restart=on-failure
{private}{RESTRICTIONS}
[Install]
WantedBy=multi-user.target
""",
    }


def grafana_dashboard():
    selector = 'job="gateway",handler="vars",host="$host"'
    queries = (
        (
            "Host CPU",
            "percent",
            '100 * (1 - avg(rate(node_cpu_seconds_total{job="host",mode="idle"}[5m])))',
        ),
        (
            "Host memory used",
            "bytes",
            'sum(node_memory_MemTotal_bytes{job="host"} - node_memory_MemAvailable_bytes{job="host"})',
        ),
        (
            "Root disk used",
            "bytes",
            'sum(node_filesystem_size_bytes{job="host",mountpoint="/"} - node_filesystem_avail_bytes{job="host",mountpoint="/"})',
        ),
        ("Tunnel connections", "short", 'sum(cloudflared_tunnel_ha_connections{job="tunnel"})'),
        ("Origin requests", "short", f"sum(increase(caddy_http_requests_total{{{selector}}}[5m]))"),
        (
            "Origin 5xx",
            "short",
            f'sum(increase(caddy_http_request_duration_seconds_count{{{selector},code=~"5.."}}[5m]))',
        ),
        (
            "Origin p95 latency",
            "s",
            f"histogram_quantile(0.95, sum by(le) (rate(caddy_http_request_duration_seconds_bucket{{{selector}}}[5m])))",
        ),
    )
    datasource = {"type": "prometheus", "uid": "arsvine-local"}
    panels = [
        {
            "id": index + 1,
            "type": "timeseries",
            "title": label,
            "datasource": datasource,
            "gridPos": {"h": 8, "w": 12, "x": index % 2 * 12, "y": index // 2 * 8},
            "fieldConfig": {
                "defaults": {"unit": unit, "custom": {"spanNulls": False}},
                "overrides": [],
            },
            "targets": [{"refId": "A", "expr": query}],
        }
        for index, (label, unit, query) in enumerate(queries)
    ]
    return {
        "uid": "arsvine-web-overview",
        "title": "Arsvine Web",
        "schemaVersion": 39,
        "time": {"from": "now-24h", "to": "now"},
        "refresh": "1m",
        "templating": {
            "list": [
                {
                    "name": "host",
                    "label": "Origin hostname",
                    "type": "query",
                    "datasource": datasource,
                    "query": 'label_values(caddy_http_requests_total{job="gateway",handler="vars"},host)',
                    "refresh": 1,
                }
            ]
        },
        "panels": panels,
    }


def provision_grafana():
    password = CONFIG / "credentials/grafana-admin-password"
    if not password.exists() and not password.is_symlink():
        write(password, secrets.token_urlsafe(36) + "\n", mode=0o600)
    attributes = password.lstat()
    if (
        not stat.S_ISREG(attributes.st_mode)
        or attributes.st_uid != 0
        or stat.S_IMODE(attributes.st_mode) != 0o600
        or not attributes.st_size
    ):
        raise ValueError("Grafana administrator password requires a nonempty root-owned 0600 file")
    provisioning = CONFIG / "grafana-provisioning"
    dashboards = CONFIG / "grafana-dashboards"
    directory(provisioning / "datasources", 0o755)
    directory(provisioning / "dashboards", 0o755)
    directory(dashboards, 0o755)
    write(
        CONFIG / "grafana.ini",
        f"""[paths]
data = /var/lib/arsvine-web-grafana
logs = /var/lib/arsvine-web-grafana/log
plugins = /var/lib/arsvine-web-grafana/plugins
provisioning = {provisioning}

[server]
http_addr = 127.0.0.1
http_port = {GRAFANA_PORT}
root_url = http://127.0.0.1:{GRAFANA_PORT}/

[security]
admin_password = $__file{{/run/credentials/arsvine-web-grafana.service/admin-password}}
cookie_samesite = lax
allow_embedding = false

[auth.anonymous]
enabled = false

[users]
allow_sign_up = false
allow_org_create = false

[analytics]
reporting_enabled = false
check_for_updates = false
check_for_plugin_updates = false

[log]
mode = console
""",
    )
    write(
        provisioning / "datasources/arsvine.yml",
        json.dumps(
            {
                "apiVersion": 1,
                "datasources": [
                    {
                        "name": "Arsvine Prometheus",
                        "uid": "arsvine-local",
                        "type": "prometheus",
                        "access": "proxy",
                        "url": f"http://127.0.0.1:{PROMETHEUS_PORT}",
                        "isDefault": True,
                        "editable": False,
                    }
                ],
            }
        )
        + "\n",
    )
    write(
        provisioning / "dashboards/arsvine.yml",
        json.dumps(
            {
                "apiVersion": 1,
                "providers": [
                    {
                        "name": "Arsvine Web",
                        "type": "file",
                        "allowUiUpdates": False,
                        "options": {"path": str(dashboards)},
                    }
                ],
            }
        )
        + "\n",
    )
    write(dashboards / "web.json", json.dumps(grafana_dashboard(), indent=2) + "\n")


def install_observation(sites, *, collectors_only=False):
    if not (CONFIG / "gateway.json").is_file():
        raise ValueError("Install the Web gateway before enabling observation")
    binaries = [
        "/usr/bin/prometheus",
        "/usr/bin/promtool",
        "/usr/bin/prometheus-node-exporter",
    ]
    if not collectors_only:
        binaries.append("/usr/share/grafana/bin/grafana")
    for binary in binaries:
        if not Path(binary).is_file():
            raise ValueError(f"Install the required host dependency {binary}")
    check_ports(sites)
    metric_configuration = observation_config(origin_only=ORIGIN_ONLY.is_file())
    with tempfile.NamedTemporaryFile(dir=CONFIG, mode="w", encoding="utf-8") as candidate:
        candidate.write(metric_configuration)
        candidate.flush()
        run("/usr/bin/promtool", "check", "config", candidate.name)
    write(CONFIG / "prometheus.yml", metric_configuration)
    units = observation_units()
    if collectors_only:
        units.pop("arsvine-web-grafana.service")
    else:
        provision_grafana()
    for name, content in units.items():
        write(UNITS / name, content)
    run("/usr/bin/systemctl", "daemon-reload")
    services = [name for name in units if name.endswith(".service")]
    run("/usr/bin/systemctl", "enable", *services)
    run("/usr/bin/systemctl", "restart", *services)


def install(sites, *, asset_hostname=None, origin_only=False):
    if origin_only and (UNITS / "arsvine-web-tunnel.service").exists():
        raise ValueError("Local-origin mode requires a host without an installed Web Tunnel")
    dependencies = [
        Path("/usr/bin/caddy"),
        Path("/usr/bin/ss"),
        Path("/usr/sbin/nft"),
        Path("/usr/sbin/runuser"),
    ]
    if not origin_only:
        dependencies.append(Path("/usr/bin/cloudflared"))
    if any(site.runtime == "node" for site in sites.values()):
        dependencies.extend(
            (Path("/usr/bin/node"), Path("/usr/bin/pkcheck"), Path("/etc/polkit-1/rules.d"))
        )
    for path in dependencies:
        if not path.exists():
            raise ValueError(f"Install the required host dependency {path}")
    required_files = ["sites.json"]
    github_file = CONFIG / "credentials/github-token"
    github_enabled = not origin_only and (github_file.exists() or github_file.is_symlink())
    if not origin_only:
        required_files.append("credentials/tunnel-token")
    if github_enabled:
        required_files.append("credentials/github-token")
    if any(
        not (CONFIG / name).is_file() or (CONFIG / name).is_symlink() for name in required_files
    ):
        raise ValueError("Install the required site registry and credential files first")
    check_ports(sites)
    controller = system_user(CONTROLLER)
    gateway = system_user(GATEWAY)
    system_user(METRICS)
    system_user(GRAFANA)
    if not origin_only:
        system_user(TUNNEL)
    for group in (CONSOLE, OBSERVER, media_group("production"), media_group("preview")):
        try:
            grp.getgrnam(group)
        except KeyError:
            run("/usr/sbin/groupadd", "--system", group)
    directory(CONFIG, 0o755)
    directory(CONFIG / "env", 0o700)
    directory(CONFIG / "run", 0o700)
    directory(CONFIG / "credentials", 0o700)
    directory(CONFIG / "tls", 0o755)
    for name in required_files:
        path = CONFIG / name
        os.chown(path, 0, 0)
        path.chmod(0o600 if name.startswith("credentials") else 0o644)
    directory(LIBEXEC, 0o755)
    write(WEB_RUNTIME, runtime_archive(), 0o755)
    directory(STATE, 0o755)
    # SQLite and downloads are private, while generated site roots are traversable only by their serving UID.
    directory(STATE / "staging", 0o700, owner=controller.pw_uid, group=controller.pw_gid)
    directory(STATE / "controller", 0o700, owner=controller.pw_uid, group=controller.pw_gid)
    observer = grp.getgrnam(OBSERVER)
    ingress_directory = STATE / "ingress"
    directory(ingress_directory, 0o2750, owner=gateway.pw_uid, group=observer.gr_gid)
    directory(GATEWAY_STATE, 0o700, owner=gateway.pw_uid, group=gateway.pw_gid)
    directory(GATEWAY_STATE / "caddy", 0o700, owner=gateway.pw_uid, group=gateway.pw_gid)
    directory(STATE / "sites", 0o755)
    provision_media_roots()
    app_units = []
    for site in sites.values():
        directory(STATE / "sites" / site.id, 0o711)
        for environment, target in site.targets.items():
            provision_access_log(
                ingress_directory / f"{site.slot(environment)}.json",
                owner=gateway.pw_uid,
                group=observer.gr_gid,
            )
            user = system_user(site.user(environment)) if site.runtime == "node" else gateway
            deployment = site.directory(environment)
            directory(deployment, 0o750, owner=controller.pw_uid, group=user.pw_gid)
            directory(
                deployment / "releases",
                0o750,
                owner=controller.pw_uid,
                group=user.pw_gid,
            )
            if site.runtime == "node":
                slot = site.slot(environment)
                unit = f"arsvine-web-{slot}.service"
                write(UNITS / unit, node_unit(site, environment))
                runtime = [
                    "NODE_ENV=production",
                    "HOSTNAME=127.0.0.1",
                    "HOST=127.0.0.1",
                    f"PORT={target.port}",
                ]
                runtime.extend(origin_environment(site, sites, environment))
                if site.id == "content":
                    media = STATE / "media" / environment
                    private = media / "content-private"
                    public = media / "public/content"
                    gid = grp.getgrnam(media_group(environment)).gr_gid
                    directory(private, 0o2700, owner=user.pw_uid, group=gid)
                    directory(public, 0o2750, owner=user.pw_uid, group=gid)
                    if private.stat().st_dev != public.stat().st_dev:
                        raise ValueError(
                            "Content staging and its public assets must share a filesystem"
                        )
                    runtime.extend(
                        (f"CONTENT_ASSET_ROOT={private}", f"CONTENT_PUBLIC_ASSET_ROOT={public}")
                    )
                    realm = sites.get("realm")
                    realm_target = realm.targets.get(environment) if realm is not None else None
                    media_hostname = (
                        asset_hostname
                        if environment == "production" and asset_hostname
                        else (realm_target.hostname if realm_target is not None else None)
                    )
                    if media_hostname:
                        runtime.append(f"CONTENT_MEDIA_ORIGIN=https://{media_hostname}")
                if site.media == "realm":
                    media = STATE / "media" / environment
                    directory(media / "private", 0o2750, group=user.pw_gid)
                    runtime.extend(
                        (
                            f"REALM_CATALOG_ROOT={media}/private",
                            f"REALM_CATALOG_POINTER={media}/private/realm/catalog/current.json",
                        )
                    )
                    if asset_hostname and environment == "production":
                        runtime.append(f"ARSVINE_PUBLIC_MEDIA_ORIGIN=https://{asset_hostname}")
                write(CONFIG / "run" / f"{slot}.env", "\n".join(runtime) + "\n", 0o600)
                app_units.append(unit)
    previous_units = CONFIG / "installed-units.json"
    if previous_units.is_file():
        previous = json.loads(previous_units.read_text(encoding="utf-8"))
        if not isinstance(previous, list) or any(
            not isinstance(unit, str)
            or not re.fullmatch(
                r"arsvine-web-[a-z][a-z0-9-]{0,23}-(?:production|preview)\.service",
                unit,
            )
            for unit in previous
        ):
            raise ValueError("Invalid installed Web unit inventory")
        for name in sorted(set(previous) - set(app_units)):
            run("/usr/bin/systemctl", "disable", "--now", name)
            (UNITS / name).unlink(missing_ok=True)
            slot = name.removeprefix("arsvine-web-").removesuffix(".service")
            (CONFIG / "run" / f"{slot}.env").unlink(missing_ok=True)
    units = shared_units(origin_only=origin_only, github_enabled=github_enabled)
    for unit, content in units.items():
        write(UNITS / unit, content)
    allowed = json.dumps(app_units)
    polkit = Path("/etc/polkit-1/rules.d")
    if polkit.is_dir():
        write(
            polkit / "60-arsvine-web.rules",
            f"""polkit.addRule(function(action, subject) {{
  if (action.id === "org.freedesktop.systemd1.manage-units" && subject.user === "{CONTROLLER}" &&
      {allowed}.indexOf(action.lookup("unit")) !== -1 &&
      ["restart", "stop"].indexOf(action.lookup("verb")) !== -1) {{
    return polkit.Result.YES;
  }}
}});
""",
        )

    def uid(user: str) -> int:
        return pwd.getpwnam(user).pw_uid

    rules = firewall(sites, uid, origin_only=origin_only)
    apply_firewall(rules, validate=True)
    write(CONFIG / "origin.nft", rules)
    adapted = run(
        "/usr/bin/caddy",
        "adapt",
        "--config",
        "-",
        "--adapter",
        "caddyfile",
        input=caddyfile(sites, asset_hostname=asset_hostname),
        capture_output=True,
        text=True,
    )
    gateway_config = (
        json.dumps(
            caddy_observed_config(json.loads(adapted.stdout), sites, asset_hostname), indent=2
        )
        + "\n"
    )
    with tempfile.NamedTemporaryFile(
        dir=CONFIG, suffix=".json", mode="w", encoding="utf-8"
    ) as candidate:
        candidate.write(gateway_config)
        candidate.flush()
        os.fchown(candidate.fileno(), 0, gateway.pw_gid)
        os.fchmod(candidate.fileno(), 0o640)
        run(
            "/usr/sbin/runuser",
            "--user",
            GATEWAY,
            "--preserve-environment",
            "--",
            "/usr/bin/caddy",
            "validate",
            "--config",
            candidate.name,
            env={"HOME": str(GATEWAY_STATE), "PATH": "/usr/bin:/usr/sbin"},
        )
    write(CONFIG / "gateway.json", gateway_config)
    if app_units:
        ensure_release_authority(
            app_units[0], controller_uid=controller.pw_uid, controller_gid=controller.pw_gid
        )
    if origin_only:
        write(ORIGIN_ONLY, "Local archive bootstrap is enabled\n")
    else:
        ORIGIN_ONLY.unlink(missing_ok=True)
    run("/usr/bin/systemctl", "daemon-reload")
    run("/usr/bin/systemctl", "enable", "arsvine-web-guard.service", *app_units)
    write(previous_units, json.dumps(app_units) + "\n", 0o600)
    run("/usr/bin/systemctl", "reload-or-restart", "arsvine-web-guard.service")
    run("/usr/bin/systemctl", "enable", "--now", "arsvine-web-gateway.service")
    run("/usr/bin/systemctl", "reload", "arsvine-web-gateway.service")
    root_certificate = GATEWAY_STATE / "caddy/pki/authorities/local/root.crt"
    trust_changed = pin_origin_ca(root_certificate, ORIGIN_CA, gateway_uid=gateway.pw_uid)
    run("/usr/bin/systemctl", "enable", "--now", "arsvine-web-controller.socket")
    run("/usr/bin/systemctl", "try-restart", "arsvine-web-controller.service")
    if not origin_only:
        run("/usr/bin/systemctl", "enable", "arsvine-web-tunnel.service")
        run(
            "/usr/bin/systemctl",
            "restart" if trust_changed else "start",
            "arsvine-web-tunnel.service",
        )
