# Hyperliquid API check

Run 2026-11-30T12:22:37.832Z


## 0x7fdafde5cfb5465924316eced2d3715494c517d1
userFills(aggregate): 2000 fills
  fields: cloid, closedPnl, coin, crossed, dir, fee, feeToken, hash, oid, px, side, startPosition, sz, tid, time, twapId
  no fills with builderFee
  HIP-3 coins: xyz:SILVER, xyz:GOLD, xyz:MU, xyz:CRCL, xyz:SNDK
  dirs: Open Short | Close Short | Close Long | Open Long
  twap fills: 0
userFillsByTime(30d, aggregate): 2000 fills, first 2026-11-29T23:45:33.060Z, last 2026-11-30T02:06:06.190Z
  reversed: 2000 fills, first 2026-11-30T12:22:03.094Z, last 2026-11-30T11:14:26.184Z
historicalOrders: 2000; types: Limit; statuses: canceled | open | badAloPxRejected | filled
  order fields: children, cloid, coin, isPositionTpsl, isTrigger, limitPx, oid, orderType, origSz, reduceOnly, side, sz, tif, timestamp, triggerCondition, triggerPx; top: order, status, statusTimestamp
userFunding(7d): 500; sample delta: {"type":"funding","coin":"BTC","usdc":"692.367021","szi":"-903.19541","fundingRate":"0.0000125","nSamples":null}
twapHistory: 8; statuses "finished" | "activated" | "error"; sample {"time":1780695975,"state":{"coin":"@334","user":"0x7fdafde5cfb5465924316eced2d3715494c517d1","side":"B","sz":"185245.21","executedSz":"185245.21","executedNtl":"40528.6467905","minutes":60,"reduceOnly":false,"randomize":true,"timestamp":1780692373676,"trigger":null,"stopPx":null},"status":{"status"
clearinghouseState: 35 positions; leverage sample {"type":"cross","value":30}

## 0x15a4f009bb324a3fb9e36137136b201e3fe0dfdb
userFills(aggregate): 943 fills
  fields: closedPnl, coin, crossed, dir, fee, feeToken, hash, oid, px, side, startPosition, sz, tid, time, twapId
  no fills with builderFee
  HIP-3 coins: none
  dirs: Open Short | Close Long | Sell | Buy | Open Long | Close Short
  twap fills: 0
userFillsByTime(30d, aggregate): 6 fills, first 2026-11-04T08:02:39.624Z, last 2026-11-05T07:08:51.203Z
  reversed: 6 fills, first 2026-11-05T07:08:51.203Z, last 2026-11-04T08:02:39.624Z
historicalOrders: 808; types: Market | Limit | Stop Market; statuses: filled | open | insufficientSpotBalanceRejected | canceled | minTradeNtlRejected | triggered
  order fields: children, cloid, coin, isPositionTpsl, isTrigger, limitPx, oid, orderType, origSz, reduceOnly, side, sz, tif, timestamp, triggerCondition, triggerPx; top: order, status, statusTimestamp
userFunding(7d): 168; sample delta: {"type":"funding","coin":"ETH","usdc":"-199.696517","szi":"-30000.0","fundingRate":"-0.0000038645","nSamples":null}
twapHistory: 0; statuses ; sample null
clearinghouseState: 1 positions; leverage sample {"type":"cross","value":20}

## 0x04889bbfa46fcf754ba06b1ca6d3e83265dcd87d
userFills(aggregate): 1100 fills
  fields: closedPnl, coin, crossed, dir, fee, feeToken, hash, oid, px, side, startPosition, sz, tid, time, twapId
  no fills with builderFee
  HIP-3 coins: none
  dirs: Open Short | Close Short | Close Long | Open Long
  twap fills: 0
userFillsByTime(30d, aggregate): 1100 fills, first 2026-11-11T04:47:50.792Z, last 2026-11-30T07:23:23.656Z
  reversed: 1100 fills, first 2026-11-30T07:23:23.656Z, last 2026-11-11T04:47:50.792Z
historicalOrders: 2000; types: Stop Market | Take Profit Market | Market | Limit; statuses: canceled | open | filled | reduceOnlyCanceled | triggered | siblingFilledCanceled
  order fields: children, cloid, coin, isPositionTpsl, isTrigger, limitPx, oid, orderType, origSz, reduceOnly, side, sz, tif, timestamp, triggerCondition, triggerPx; top: order, status, statusTimestamp
userFunding(7d): 123; sample delta: {"type":"funding","coin":"BTC","usdc":"-344.958749","szi":"450.0","fundingRate":"0.0000125","nSamples":null}
twapHistory: 0; statuses ; sample null
clearinghouseState: 1 positions; leverage sample {"type":"cross","value":15}

1m candles for BTC over 10 days: 5000, oldest 2026-11-27T01:03:00.000Z
daily swing over top 50: p25 5.25%, median 7.34%, p75 9.79%
  lowest: TRX 1.5%, PAXG 3.3%, BNB 4.0%, WLFI 4.2%, BTC 4.8%
  highest: PONS 13.9%, BLUR 14.6%, XTEN 15.0%, INIT 15.2%, CASHCAT 17.4%
