"use server";
import { revalidatePath } from "next/cache";
import { getApi } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { assertId, InvalidInputError } from "@/lib/validate";
import type { MspChannel, MspChannelPatch, MspChannelTest } from "@/lib/api/types";
import { fail, type ActionResult } from "@/lib/action-result";
import { channelIdProblem } from "@/lib/msp-channels";

/**
 * Settings › Integrations writes for the MSP Slack channels (API-CONTRACT "구현 메모 #39 MSP 공용 채널"): ADMIN only. Session first, then the
 * role (a portal user and a lower role are refused here, before input is looked at), then the input, then the API call. The API checks again
 * (all-customer ADMIN, verification before enabling, the one-minute test limit, the cap of 10) and what it answers wins.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const data = await fn();
    revalidatePath("/settings/integrations");
    return { ok: true, data };
  } catch (e) {
    return fail(e);
  }
}

/** POST /notification-channels: the channel starts off and not verified, whatever is sent. */
export async function addMspChannel(slackChannelId: string): Promise<ActionResult<MspChannel>> {
  return run(async () => {
    const id = typeof slackChannelId === "string" ? slackChannelId.trim() : "";
    const problem = channelIdProblem(id);
    if (problem) throw new InvalidInputError(problem);
    return (await getApi()).createMspChannel(id);
  });
}

/** PATCH /notification-channels/{id}: the new Slack channel ID, or on / off. Not both at once (a new ID is never enabled in the same step). */
export async function updateMspChannel(channelId: string, patch: MspChannelPatch): Promise<ActionResult<MspChannel>> {
  return run(async () => {
    const id = assertId(channelId, "channel");
    const o = (patch ?? {}) as unknown as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined);
    if (keys.length !== 1 || !["slackChannelId", "enabled"].includes(keys[0]!)) throw new InvalidInputError("Change one thing at a time.");
    const body: MspChannelPatch = {};
    if (keys[0] === "enabled") {
      if (typeof o.enabled !== "boolean") throw new InvalidInputError("Enabled is on or off.");
      body.enabled = o.enabled;
    } else {
      const v = typeof o.slackChannelId === "string" ? o.slackChannelId.trim() : "";
      const problem = channelIdProblem(v);
      if (problem) throw new InvalidInputError(problem);
      body.slackChannelId = v;
    }
    return (await getApi()).patchMspChannel(id, body);
  });
}

/**
 * POST /notification-channels/{id}/test: sends the fixed test message. A delivery that fails is still an answer (`ok:false` with a reason, HTTP 200);
 * the one-minute limit (429, `retryAfterSec`) and a server without Slack set up (503) come back as failures.
 */
export async function sendMspChannelTest(channelId: string): Promise<ActionResult<MspChannelTest>> {
  return run(async () => (await getApi()).testMspChannel(assertId(channelId, "channel")));
}
