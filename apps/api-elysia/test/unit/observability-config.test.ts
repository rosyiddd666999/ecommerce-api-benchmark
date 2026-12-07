import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DOCUMENTED_METRIC_NAMES } from "../../src/metrics/registry";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), "utf8");
}

describe("Observability provisioning configs & Grafana dashboard (unit)", () => {
  it("provisions Grafana dashboards YAML and valid API Overview dashboard aligned with Prometheus metrics", () => {
    const providerYaml = readRepoFile(
      "infra/grafana/provisioning/dashboards/dashboards.yml",
    );
    expect(providerYaml).toContain("apiVersion: 1");
    expect(providerYaml).toContain("type: file");
    expect(providerYaml).toContain(
      "path: /etc/grafana/provisioning/dashboards",
    );

    const datasourceYaml = readRepoFile(
      "infra/grafana/provisioning/datasources/prometheus.yml",
    );
    expect(datasourceYaml).toContain("url: http://prometheus:9090");

    const dashboardRaw = readRepoFile(
      "infra/grafana/provisioning/dashboards/api-overview.json",
    );
    const dashboard = JSON.parse(dashboardRaw) as {
      title: string;
      uid: string;
      schemaVersion: number;
      panels: Array<{
        id: number;
        title: string;
        targets: Array<{ expr: string }>;
      }>;
    };

    expect(dashboard.uid).toBe("niche-ecommerce-api-overview");
    expect(dashboard.panels.length).toBeGreaterThanOrEqual(8);

    const allExpressions = dashboard.panels
      .flatMap((panel) => panel.targets.map((target) => target.expr))
      .join("\n");

    for (const metricName of DOCUMENTED_METRIC_NAMES) {
      expect(allExpressions).toContain(metricName);
    }

    expect(allExpressions).toContain("process_cpu_seconds_total");
    expect(allExpressions).toContain("process_resident_memory_bytes");
    expect(allExpressions).toContain("email|maintenance");
  });

  it("keeps deploy workflow, Caddyfile, and Prometheus scrape target aligned", () => {
    const caddyfile = readRepoFile("infra/Caddyfile");
    expect(caddyfile).toContain("@metrics path /metrics");
    expect(caddyfile).toContain("respond @metrics 404");

    const prometheusYml = readRepoFile("infra/prometheus/prometheus.yml");
    expect(prometheusYml).toContain("api:3000");

    const deployWorkflow = readRepoFile(".github/workflows/deploy.yml");
    expect(deployWorkflow).toContain(
      "infra/grafana/provisioning/dashboards/dashboards.yml",
    );
    expect(deployWorkflow).toContain(
      "infra/grafana/provisioning/dashboards/api-overview.json",
    );
  });
});
