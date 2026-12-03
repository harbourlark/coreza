import { RestClient } from "@siebly/hyperliquid-api";
import type { Candle, OpenOrder, SpotBalance, SpotMeta } from "@siebly/hyperliquid-api";
import { Bar, BrokerOperation, toBarSeries } from "../../types";

type HyperliquidInterval = Candle["i"];

const INTERVAL_MS: Record<HyperliquidInterval, number> = {
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "8h": 28_800_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
  "3d": 259_200_000,
  "1w": 604_800_000,
  "1M": 2_592_000_000,
};

/** Hyperliquid returns at most 5000 candles per request. */
const MAX_CANDLES = 5000;
const DEFAULT_LIMIT = 100;

const clients = new Map<string, RestClient>();

/**
 * Returns a cached public client per environment. Testnet is the default;
 * only environment "live" uses mainnet.
 */
function getClient(input: any): RestClient {
  const testnet = input?.environment !== "live";
  const key = testnet ? "testnet" : "live";
  let client = clients.get(key);
  if (!client) {
    client = new RestClient({ testnet });
    clients.set(key, client);
  }
  return client;
}

const ACCOUNT_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

/**
 * Account reads use the saved public account address, so no key is needed.
 * Testnet is the default; only environment "live" uses mainnet.
 */
function getAccountClient(input: any, creds: any) {
  const accountAddress = String(creds?.account_address ?? "").trim();
  if (!ACCOUNT_ADDRESS_PATTERN.test(accountAddress)) {
    throw new Error("A valid Hyperliquid account address is required");
  }
  const client = new RestClient({ testnet: input?.environment !== "live", accountAddress });
  return { client, accountAddress };
}

/** Parses a node date field (epoch ms or date string) to epoch ms. */
function toTimestamp(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const ms = typeof value === "number" ? value : new Date(String(value)).getTime();
  if (!Number.isFinite(ms)) throw new Error(`${field} is not a valid date`);
  return ms;
}

/** Maps a Hyperliquid candle to the shared Bar shape. */
export function fromHyperliquidCandle(c: Candle): Bar {
  return {
    time: c.t,
    open: Number(c.o),
    high: Number(c.h),
    low: Number(c.l),
    close: Number(c.c),
    volume: Number(c.v),
    trades: c.n,
    closeTime: c.T,
  };
}

/** Maps a spot balance; available is the total minus what open orders hold. */
export function fromHyperliquidSpotBalance(b: SpotBalance) {
  const total = Number(b.total);
  const hold = Number(b.hold);
  return { coin: b.coin, total, hold, available: Number((total - hold).toFixed(8)) };
}

/** Maps spot pair ids such as "@107" to names such as "HYPE/USDC". */
export function getSpotPairNames(meta: SpotMeta): Map<string, string> {
  const tokenNames = new Map(meta.tokens.map((t) => [t.index, t.name]));
  return new Map(
    meta.universe.map((pair) => [
      pair.name,
      `${tokenNames.get(pair.tokens[0])}/${tokenNames.get(pair.tokens[1])}`,
    ]),
  );
}

/** Maps an open order to the shared order shape; side "B" is a bid. */
export function fromHyperliquidOpenOrder(o: OpenOrder, pairNames: Map<string, string>) {
  return {
    order_id: o.oid,
    client_order_id: o.cloid ?? null,
    symbol: pairNames.get(o.coin) ?? o.coin,
    side: o.side === "B" ? "buy" : "sell",
    price: Number(o.limitPx),
    size: Number(o.sz),
    original_size: Number(o.origSz ?? o.sz),
    timestamp: o.timestamp,
  };
}

export const hyperliquidOperations: Record<string, BrokerOperation> = {
  get_candle: {
    method: "post",
    path: "/info",
    /**
     * Spot candles via the Hyperliquid info endpoint. The symbol is a spot
     * pair such as "HYPE/USDC"; the SDK resolves it to the pair's coin id
     * (for example "@107" on mainnet), which differs between environments.
     */
    execute: async ({ input }) => {
      const symbol = String(input?.symbol ?? "").trim().toUpperCase();
      if (!symbol) throw new Error("symbol is required for get_candle");
      if (!symbol.includes("/")) {
        throw new Error("Hyperliquid get_candle supports spot pairs only, e.g. HYPE/USDC");
      }

      const interval = (input?.interval || "1h") as HyperliquidInterval;
      const intervalMs = INTERVAL_MS[interval];
      if (!intervalMs) throw new Error(`Unsupported Hyperliquid interval: ${interval}`);

      const limit = Math.min(Math.max(Number(input?.limit) || DEFAULT_LIMIT, 1), MAX_CANDLES);
      const endTime = toTimestamp(input?.endTime, "endTime");
      const startTime =
        toTimestamp(input?.startTime, "startTime") ??
        (endTime ?? Date.now()) - limit * intervalMs;

      const client = getClient(input);
      const asset = await client.resolveAsset(symbol);
      if (asset.kind !== "spot") {
        throw new Error(`${symbol} is not a Hyperliquid spot pair`);
      }

      const candles = await client.getCandles({
        coin: asset.canonicalName,
        interval,
        startTime,
        endTime,
      });

      const bars = candles.slice(-limit).map(fromHyperliquidCandle);
      return toBarSeries(symbol, interval, bars);
    },
  },

  get_account: {
    method: "post",
    path: "/info",
    /** Spot token balances for the saved account address. */
    execute: async ({ input, creds }) => {
      const { client, accountAddress } = getAccountClient(input, creds);
      const { balances } = await client.getSpotBalances();
      return {
        account_address: accountAddress,
        balances: balances.map(fromHyperliquidSpotBalance),
      };
    },
  },
  get_orders: {
    method: "post",
    path: "/info",
    /** Open spot orders for the saved account address. */
    execute: async ({ input, creds }) => {
      const { client, accountAddress } = getAccountClient(input, creds);
      const [openOrders, spotMeta] = await Promise.all([
        client.getOpenOrders(),
        client.getSpotMetadata(),
      ]);
      const pairNames = getSpotPairNames(spotMeta);
      const orders = openOrders
        .filter((order) => pairNames.has(order.coin))
        .map((order) => fromHyperliquidOpenOrder(order, pairNames));
      return { account_address: accountAddress, orders };
    },
  },
};
