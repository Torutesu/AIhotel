"""Report staging host health without including application or customer data."""

import argparse
import os
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen

import boto3
from botocore.config import Config


def worker_recent(now_us):
    properties = subprocess.run(
        ["systemctl", "show", "revest-recompute.service", "--property",
         "ActiveState,Result,ExecMainExitTimestampMonotonic,ExecMainStartTimestampMonotonic"],
        check=True, capture_output=True, text=True, timeout=5,
    ).stdout
    status = dict(line.split("=", 1) for line in properties.splitlines())
    if status["ActiveState"] == "activating":
        start_us = int(status["ExecMainStartTimestampMonotonic"])
        return start_us > 0 and 0 <= now_us - start_us <= 25 * 60 * 10**6
    exit_us = int(status["ExecMainExitTimestampMonotonic"])
    return status["Result"] == "success" and exit_us > 0 and 0 <= now_us - exit_us <= 120 * 10**6


def queue_clear():
    result = subprocess.run(
        ["psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-d", "revest", "-c", '''
SELECT NOT EXISTS (
  SELECT 1
  FROM "ReservationCapture" c
  JOIN "Hotel" h ON h.id = c."hotelId" AND h."tenantId" = c."tenantId"
  JOIN "Tenant" t ON t.id = c."tenantId"
  WHERE c.status = 'APPLIED' AND c."recomputeStatus" != 'SUCCEEDED'
    AND coalesce(c."committedAt", c."createdAt") < now() - interval '30 minutes'
    AND h."isActive" AND t."isActive"
    AND (t."trialExpiresAt" IS NULL OR t."trialExpiresAt" > now())
)'''], check=True, capture_output=True, text=True, timeout=7,
    )
    return result.stdout.strip() == "t"


def http_ready(url):
    try:
        with urlopen(url, timeout=5) as response:
            return response.status == 200
    except (URLError, TimeoutError):
        return False


def dependency_failures(ready_url, monitor_tunnel=False):
    failures = []
    if not http_ready(ready_url):
        failures.append("api_database")
    if monitor_tunnel and not http_ready("http://127.0.0.1:20241/ready"):
        failures.append("cloudflare_tunnel")

    try:
        timer_active = subprocess.run(
            ["systemctl", "is-active", "--quiet", "revest-recompute.timer"],
            check=False, timeout=5,
        ).returncode == 0
        if not timer_active or not worker_recent(time.monotonic_ns() // 1000):
            failures.append("recompute_worker")
    except (subprocess.SubprocessError, ValueError, KeyError, OSError):
        failures.append("recompute_worker")

    try:
        if not queue_clear():
            failures.append("recompute_queue")
    except (subprocess.SubprocessError, OSError):
        failures.append("recompute_queue")
    return failures


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--region", required=True)
    parser.add_argument("--instance-id", required=True)
    args = parser.parse_args()
    failures = dependency_failures(
        "http://127.0.0.1:3001/readyz",
        monitor_tunnel=os.environ.get("MONITOR_CLOUDFLARE_TUNNEL") == "1",
    )
    print("Unhealthy checks: " + ", ".join(failures) if failures else "All checks passed", flush=True)
    client = boto3.client(
        "cloudwatch", region_name=args.region,
        config=Config(connect_timeout=4, read_timeout=4, retries={"mode": "standard", "total_max_attempts": 2}),
    )
    client.put_metric_data(
        Namespace="Revest/Staging",
        MetricData=[{
            "MetricName": "HostHealthy",
            "Dimensions": [{"Name": "InstanceId", "Value": args.instance_id}],
            "Value": int(not failures),
            "Unit": "Count",
        }],
    )
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
