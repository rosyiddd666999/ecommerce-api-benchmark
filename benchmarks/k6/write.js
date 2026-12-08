import { check } from "k6";
import http from "k6/http";
import {
  buildOrderHeaders,
  buildOrderPayload,
  resolveApiBase,
  uuidv4,
} from "./utils.js";

const API_BASE = resolveApiBase(__ENV.BASE_URL);
const RATE = Number(__ENV.RATE || 100);
const DURATION = __ENV.DURATION || "120s";
const WRITE_MODE = (__ENV.WRITE_MODE || "distributed").toLowerCase();
const HOT_PRODUCT_ID = Number(__ENV.HOT_PRODUCT_ID || 1);
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";
const BENCHMARK_USER_ID = __ENV.BENCHMARK_USER_ID || "1";
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 100);
const MAX_VUS = Number(__ENV.MAX_VUS || 1000);

export const options = {
  scenarios: {
    writes: {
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
    http_req_duration: ["p(95)<500"],
  },
};

export default function () {
  const productId =
    WRITE_MODE === "hot" ? HOT_PRODUCT_ID : ((__VU + __ITER) % 100) + 1;

  const res = http.post(`${API_BASE}/orders`, buildOrderPayload(productId), {
    headers: buildOrderHeaders({
      authToken: AUTH_TOKEN,
      benchmarkUserId: BENCHMARK_USER_ID,
      idempotencyKey: uuidv4(),
    }),
  });

  check(res, {
    "status is 201": (r) => r.status === 201,
    "has order id": (r) => {
      try {
        return typeof r.json("data.id") === "number";
      } catch {
        return false;
      }
    },
  });
}
