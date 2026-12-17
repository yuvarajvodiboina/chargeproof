import {
  formatPaddleApiError,
  PaddleSandboxClient,
  type PaddleApiClient,
} from "./http-client.js";
import { assertSafePaddleKey } from "./guard.js";

export const CHARGEPROOF_PADDLE_PREFIX = "chargeproof-";

export function paddleNotificationSettingDescription(runId: string): string {
  return `${CHARGEPROOF_PADDLE_PREFIX}${runId}-simulation-sink`;
}

export interface ChargeproofPaddleSettingSummary {
  id: string;
  description: string;
  destination: string;
  trafficSource: string;
}

export async function listChargeproofNotificationSettings(input: {
  apiKey: string | undefined;
  runId?: string;
  client?: Pick<PaddleApiClient, "listNotificationSettings">;
}): Promise<ChargeproofPaddleSettingSummary[]> {
  const safeKey = assertSafePaddleKey(input.apiKey);
  const paddle = input.client ?? new PaddleSandboxClient(safeKey);

  const prefix = input.runId
    ? `${CHARGEPROOF_PADDLE_PREFIX}${input.runId}`
    : CHARGEPROOF_PADDLE_PREFIX;

  try {
    const all = await paddle.listNotificationSettings();
    return all
      .filter((item) => typeof item["description"] === "string" && item["description"].startsWith(prefix))
      .map((item) => ({
        id: item.id,
        description: String(item["description"] ?? ""),
        destination: String(item["destination"] ?? ""),
        trafficSource: String(item["traffic_source"] ?? ""),
      }));
  } catch (error) {
    throw new Error(formatPaddleApiError(error));
  }
}

export async function deleteChargeproofNotificationSettings(input: {
  apiKey: string | undefined;
  settingIds: readonly string[];
  client?: Pick<PaddleApiClient, "deleteNotificationSetting">;
}): Promise<{ deletedIds: string[]; errors: Array<{ id: string; message: string }> }> {
  const safeKey = assertSafePaddleKey(input.apiKey);
  const paddle = input.client ?? new PaddleSandboxClient(safeKey);

  const deletedIds: string[] = [];
  const errors: Array<{ id: string; message: string }> = [];

  for (const id of input.settingIds) {
    try {
      await paddle.deleteNotificationSetting(id);
      deletedIds.push(id);
    } catch (error) {
      errors.push({ id, message: formatPaddleApiError(error) });
    }
  }

  return { deletedIds, errors };
}
