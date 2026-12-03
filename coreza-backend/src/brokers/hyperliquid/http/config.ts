import { BrokerConfig } from "../../types";
import { hyperliquidOperations } from "./operations";

export const hyperliquidConfig: BrokerConfig = {
  authType: "api_key",
  baseUrl: (_creds: any, input?: any) =>
    input?.environment === "live"
      ? "https://api.hyperliquid.xyz"
      : "https://api.hyperliquid-testnet.xyz",
  // Market data and account reads use public info requests, so no auth headers are needed.
  makeAuthHeaders: () => ({}),
  operations: hyperliquidOperations,
};
