/**
 * Bitstamp Provider Adapter
 *
 * Order book: https://www.bitstamp.net/api/v2/order_book/btcusd/
 * Taker fee + source: shared/feeSchedule.ts (PUBLISHED_FEES.bitstamp, dated FEES_CHECKED_ON)
 *
 * Geographic: Bitstamp is available in the US nationwide, including New York.
 */

import type { ProviderAdapter, ProviderResult, RankedResult, UnrankedResult } from '../types.js';
import { PROVIDER_TIMEOUT_MS, STALE_TTL_MS, ORDERBOOK_CACHE_MS } from '../types.js';
import { PUBLISHED_FEES, feeSourceCitation } from '../../../shared/feeSchedule.js';
import { walkOrderBook, applyTakerFee, parseBitstampBook } from '../orderbook.js';

const ORDER_BOOK_URL = 'https://www.bitstamp.net/api/v2/order_book/btcusd/';
const TAKER_FEE_RATE = PUBLISHED_FEES.bitstamp.takerRate;
const FEE_RATE_SOURCE = feeSourceCitation(PUBLISHED_FEES.bitstamp);
const ORDER_BOOK_SOURCE = 'Bitstamp public REST API v2 /order_book/btcusd/ endpoint';
const PURCHASE_URL = 'https://www.bitstamp.net/markets/btc/usd/';
const NAME = 'Bitstamp';

interface CacheEntry { raw: unknown; fetchedAt: number }
let cache: CacheEntry | null = null;

async function fetchOrderBook(timeoutMs: number): Promise<{ raw: unknown; fetchedAt: number; fromCache: boolean }> {
  const now = Date.now();
  if (cache && now - cache.fetchedAt < ORDERBOOK_CACHE_MS) {
    return { raw: cache.raw, fetchedAt: cache.fetchedAt, fromCache: true };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(ORDER_BOOK_URL, {
      signal: controller.signal,
      headers: { 'User-Agent': 'BitcoinBytes/1.0 (comparison-tool; contact@xbitcoinbytes.com)' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    cache = { raw, fetchedAt: Date.now() };
    return { raw, fetchedAt: cache.fetchedAt, fromCache: false };
  } catch (err) {
    if (cache && Date.now() - cache.fetchedAt < STALE_TTL_MS) {
      return { raw: cache.raw, fetchedAt: cache.fetchedAt, fromCache: true };
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const bitstampAdapter: ProviderAdapter = {
  id: 'bitstamp',
  name: NAME,
  purchaseUrl: PURCHASE_URL,

  async getQuote(usdAmount: number, timeoutMs = PROVIDER_TIMEOUT_MS): Promise<ProviderResult> {
    const fetchedAt = Date.now();
    try {
      const { raw, fetchedAt: bookFetchedAt, fromCache } = await fetchOrderBook(timeoutMs);
      const asks = parseBitstampBook(raw);
      if (asks.length === 0) throw new Error('Bitstamp: order book returned no valid ask levels');

      const walk = walkOrderBook(asks, usdAmount);
      if (!walk.fullyFilled) {
        return {
          providerId: 'bitstamp', providerName: NAME, providerUrl: PURCHASE_URL, state: 'incomplete',
          reason: `Order book depth insufficient to fill $${usdAmount.toLocaleString()} USD at this time`,
          fetchedAt,
        } satisfies UnrankedResult;
      }

      const { btcReceived, feeUsd, feePercent, effectivePricePerBtc } = applyTakerFee(walk, usdAmount, TAKER_FEE_RATE);
      const dataAgeMs = Date.now() - bookFetchedAt;
      const state = fromCache && dataAgeMs > STALE_TTL_MS ? 'stale' : 'live';
      return {
        providerId: 'bitstamp', providerName: NAME, providerUrl: PURCHASE_URL, state,
        btcReceived, effectivePricePerBtc, feeUsd, feePercent, usdSpent: usdAmount,
        bestAsk: asks[0].price, levelsConsumed: walk.levelsConsumed, takerFeeRate: TAKER_FEE_RATE,
        feeRateSource: FEE_RATE_SOURCE, feeRateSourceUrl: PUBLISHED_FEES.bitstamp.sourceUrl,
        orderBookSource: ORDER_BOOK_SOURCE, fetchedAt: bookFetchedAt, dataAgeMs,
      } satisfies RankedResult;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        providerId: 'bitstamp', providerName: NAME, providerUrl: PURCHASE_URL, state: 'unavailable',
        reason: `Bitstamp data unavailable: ${message}`, fetchedAt,
      } satisfies UnrankedResult;
    }
  },
};
