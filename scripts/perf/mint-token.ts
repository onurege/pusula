/**
 * Prints a short-lived merkez session token for LOCAL benchmarking only
 * (signed with this process' JWT secret from --env-file). The dist set is the
 * largest merkez scope so the request hits the same cache key a real merkez
 * user would.
 */
import { signSession, listMerkezScopes, closePool } from "../../packages/core/src/index.js";

const scopes = (await listMerkezScopes()).sort((a, b) => b.length - a.length);
const token = await signSession({
  userId: -1,
  username: "perf-bench",
  displayName: "perf-bench",
  role: "merkez",
  allowedDistKods: scopes[0] ?? [],
});
process.stdout.write(token);
await closePool();
