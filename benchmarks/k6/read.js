import { check } from "k6";
import http from "k6/http";
import { resolveApiBase } from "./utils.js";

const API_BASE = resolveApiBase(__ENV.BASE_URL);
const RATE = Number(__ENV.RATE || 300);
const DURATION = __ENV.DURATION || "120s";
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 100);
const MAX_VUS = Number(__ENV.MAX_VUS || 1000);

export const options = {
  scenarios: {
    reads: {
      executor: "constant-arrival-rate",
      rate: RATE,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: PRE_ALLOCATED_VUS,
      maxVUs: MAX_VUS,
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<200"],
  },
};

export default function () {
  const res = http.get(
    `${API_BASE}/products?category_id=1&page=1&limit=20&sort=id`,
  );
  check(res, {
    "status is 200": (r) => r.status === 200,
    "has 20 products": (r) => {
      try {
        const items = r.json("data");
        return Array.isArray(items) && items.length === 20;
      } catch {
        return false;
      }
    },
  });
}
