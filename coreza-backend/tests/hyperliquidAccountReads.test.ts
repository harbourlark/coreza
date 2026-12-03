import {
  fromHyperliquidOpenOrder,
  fromHyperliquidSpotBalance,
  getSpotPairNames,
  hyperliquidOperations,
} from "../src/brokers/hyperliquid/http/operations";

describe("hyperliquid spot account reads", () => {
  const pairNames = getSpotPairNames({
    tokens: [
      { index: 0, name: "USDC" },
      { index: 150, name: "HYPE" },
    ],
    universe: [{ index: 107, name: "@107", isCanonical: true, tokens: [150, 0] }],
  } as any);

  it("names spot pairs from the spot metadata", () => {
    expect(pairNames.get("@107")).toBe("HYPE/USDC");
  });

  it("maps a balance and subtracts the amount held by open orders", () => {
    expect(
      fromHyperliquidSpotBalance({ coin: "HYPE", total: "10.5", hold: "0.3", entryNtl: "0", token: 150 }),
    ).toEqual({ coin: "HYPE", total: 10.5, hold: 0.3, available: 10.2 });
  });

  it("maps an open order to a named pair and a buy or sell side", () => {
    expect(
      fromHyperliquidOpenOrder(
        { oid: 42, cloid: null, coin: "@107", limitPx: "25.5", sz: "2", origSz: "3", side: "B", timestamp: 1700000000000 },
        pairNames,
      ),
    ).toEqual({
      order_id: 42,
      client_order_id: null,
      symbol: "HYPE/USDC",
      side: "buy",
      price: 25.5,
      size: 2,
      original_size: 3,
      timestamp: 1700000000000,
    });
  });

  it("rejects a missing account address before any request", async () => {
    await expect(
      hyperliquidOperations.get_account.execute!({ input: {}, creds: {} } as any),
    ).rejects.toThrow("valid Hyperliquid account address");
  });
});
