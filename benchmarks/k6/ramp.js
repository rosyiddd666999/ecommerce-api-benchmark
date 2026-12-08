import { check } from "k6";
import http from "k6/http";
import {
  buildOrderHeaders,
  buildOrderPayload,
  resolveApiBase,
  resolveRootBase,
  uuidv4,
} from "./utils.js";

const ROOT_BASE = resolveRootBase(__ENV.BASE_URL);
const API_BASE = resolveApiBase(__ENV.BASE_URL);
const TARGET = (__ENV.TARGET || "read").toLowerCase();
const START_RATE = Number(__ENV.START_RATE || 10);
const MAX_RATE = Number(__ENV.MAX_RATE || 2000);
const STAGE_SECONDS = Number(__ENV.STAGE_SECONDS || 30);
const STEPS = Number(__ENV.STEPS || 10);
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";
const BENCHMARK_USER_ID = __ENV.BENCHMARK_USER_ID || "1";
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 100);
const MAX_VUS = Number(__ENV.MAX_VUS || 1000);

function buildStages(startRate, maxRate, steps, stageSeconds) {
  const stages = [];
  const count = Math.max(1, steps);
  for (let i = 1; i <= count; i += 1) {
    const ratio = i / count;
    const target = Math.max(
      1,
      Math.round(startRate + (maxRate - startRate) * ratio),
    );
    stages.push({ target, duration: `${stageSeconds}s` });
  }
  return stages;
}

export const options = {
  scenarios: {
    ramp: {
      executor: "ramping-arrival-rate",
      startRate: START_RATE,
      timeUnit: "1s",
      preAllocatedVUs: PRE_ALLOCATED_VUS,
      maxVUs: MAX_VUS,
      stages: buildStages(START_RATE, MAX_RATE, STEPS, STAGE_SECONDS),
    },
  },
};

export default function () {
  if (TARGET === "health") {
    const res = http.get(`${ROOT_BASE}/health`);
    check(res, { "status is 200": (r) => r.status === 200 });
    return;
  }

  if (TARGET === "write") {
    const productId = ((__VU + __ITER) % 100) + 1;
    const res = http.post(`${API_BASE}/orders`, buildOrderPayload(productId), {
      headers: buildOrderHeaders({
        authToken: AUTH_TOKEN,
        benchmarkUserId: BENCHMARK_USER_ID,
        idempotencyKey: uuidv4(),
      }),
    });
    check(res, { "status is 201": (r) => r.status === 201 });
    return;
  }

  const res = http.get(
    `${API_BASE}/products?category_id=1&page=1&limit=20&sort=id`,
  );
  check(res, { "status is 200": (r) => r.status === 200 });
}
