import { notFound } from "next/navigation";
import { getApi } from "@/lib/api";
import { ApiError, isHidden } from "@/lib/api/client";
import { Card, EmptyState } from "@alarmops/design-system";
import type { MspChannel } from "@/lib/api/types";
import { SubNav } from "@/components/SubNav";
import { MSP_WIDE_NARROWED, canManageMspWide, narrowedAdmin } from "@/lib/msp-wide";
import { MspChannels } from "./MspChannels";
import "./integrations.css";

/**
 * Settings › Integrations (docs/ui/screens/integrations.md; API-CONTRACT "구현 메모 #39 MSP 공용 채널"): the MSP's shared Slack channels.
 * Only an ADMIN with all customers may read them: for everybody else the API answers 403 (other staff, a narrower ADMIN) or 404 (portal user),
 * and the page is then the same "not available" page as Users. Reads are not role-gated here: the API decides.
 */
export default async function Page() {
  const api = await getApi();
  const me = await api.me();
  if (me.kind === "CUSTOMER") notFound();

  let unavailable = !canManageMspWide(me);
  let channels: MspChannel[] = [];
  let error: string | null = null;
  try {
    if (unavailable) throw new ApiError(403, "FORBIDDEN", "", "");
    channels = (await api.listMspChannels()).items;
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) unavailable = true;
    else if (isHidden(e)) notFound();
    else error = "Could not load the channels. Try again.";
  }

  if (unavailable) {
    return (
      <div className="page">
        <div className="ph"><div><h1 tabIndex={-1}>Integrations</h1></div></div>
        <SubNav />
        <Card title="Not available for your role">
          <div className="mc-unavailable" data-testid="mc-unavailable"><EmptyState title="Not available for your role" detail={narrowedAdmin(me) ? MSP_WIDE_NARROWED : "Only admins with access to all customers can manage the MSP Slack channels. Ask an admin with access to all customers."} /></div>
        </Card>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="ph"><div><h1 tabIndex={-1}>Integrations</h1><div className="desc">Where AlarmOps sends the MSP&apos;s own alerts: the shared Slack channels. Only admins with access to all customers see this page.</div></div></div>
      <SubNav />
      <MspChannels channels={channels} error={error} />
    </div>
  );
}
