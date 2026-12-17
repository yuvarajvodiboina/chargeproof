import type { ProviderName } from "../types.js";
import { paddleProviderAdapter } from "./paddle/index.js";
import { stripeProviderAdapter } from "./stripe/index.js";
import type { ProviderAdapter } from "./types.js";

export const DEFAULT_PROVIDER: ProviderName = "paddle";

export const PROVIDER_ADAPTERS: Readonly<Record<ProviderName, ProviderAdapter>> = {
  paddle: paddleProviderAdapter,
  stripe: stripeProviderAdapter,
};

export function getProviderAdapter(provider: ProviderName = DEFAULT_PROVIDER): ProviderAdapter {
  return PROVIDER_ADAPTERS[provider];
}
