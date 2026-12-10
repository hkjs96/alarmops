import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { ApiError, type ConsoleApi } from "@/lib/api/client";

/**
 * The caller is an ADMIN with access to all customers (#306). The console's Me has no customer range, so the probe is GET /users, which
 * only such an admin may read: a 403 (FORBIDDEN, or ROLE_REQUIRED) means a narrower ADMIN, and the write is not sent. Any other failure
 * (503, a timeout) is thrown as it is, so "busy" is never reported as "not allowed". Session first, then the role, then the probe.
 * Throws an ApiError, so the actions' `fail()` keeps the code FORBIDDEN.
 */
export async function requireAllCustomersAdmin(api: ConsoleApi): Promise<void> {
  await requireSession();
  await requireRole("ADMIN");
  try {
    await api.listUsers({ kind: "INTERNAL" });
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) throw new ApiError(403, "FORBIDDEN", "Only an admin with access to all customers can do this.", "");
    throw e;
  }
}
