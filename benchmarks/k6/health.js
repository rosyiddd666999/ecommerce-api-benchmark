import { check } from "k6";
import http from "k6/http";
import { resolveRootBase } from "./utils.js";

const ROOT_BASE = resolveRootBase(__ENV.BASE_URL);
const RATE = Number(__ENV.RATE || 500);
const DURATION = __ENV.DURATION || "60s";
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 50);
const MAX_VUS = Number(__ENV.MAX_VUS || 500);

export const options = {
  scenarios: {
    health: {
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
  const res = http.get(`${ROOT_BASE}/health`);
  check(res, {
    "status is 200": (r) => r.status === 200,
    "status is ok": (r) => {
      try {
        return r.json("status") === "ok";
      } catch {
        return false;
      }
    },
  });
}
