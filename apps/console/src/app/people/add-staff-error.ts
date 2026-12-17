import { errorLine, type Failure } from "@/lib/errors";
import { MSP_WIDE_FORBIDDEN } from "@/lib/msp-wide";

/**
 * The sentence for a refused Add staff member. Creating MSP staff needs an ADMIN with access to all customers; a narrowed ADMIN gets
 * 404 (API-CONTRACT "직원 연락처", B-1) or 403 FORBIDDEN, and either is the same MSP-wide sentence here (nothing else on this form can be a 404).
 * ROLE_REQUIRED keeps the role wording.
 */
export const addStaffErrorText = (f: Failure): string =>
  f.code === "FORBIDDEN" || f.code === "NOT_FOUND" ? MSP_WIDE_FORBIDDEN : errorLine(f, { what: "Adding staff" });
