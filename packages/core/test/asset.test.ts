import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssetBase, AssetCategory, AssetDetailDto, AssetDto, AssetDtoMapper, AssetType, Blockchain, FeeTier } from '../src';

class Asset extends AssetBase {}

function asset(values: Partial<Asset>): Asset {
  return Object.assign(new Asset(), {
    id: 113,
    name: 'BTC',
    uniqueName: 'Bitcoin/BTC',
    description: 'Bitcoin',
    type: AssetType.COIN,
    category: AssetCategory.PUBLIC,
    dexName: 'BTC',
    chainId: null,
    decimals: 8,
    buyable: true,
    sellable: true,
    cardBuyable: true,
    cardSellable: true,
    instantBuyable: true,
    instantSellable: true,
    refundEnabled: true,
    paymentEnabled: false,
    refEnabled: true,
    comingSoon: false,
    personalIbanEnabled: false,
    blockchain: Blockchain.BITCOIN,
    sortOrder: 1,
    approxPriceUsd: 55000,
    approxPriceChf: 50000,
    approxPriceEur: 52000,
    financialType: 'BTC',
    ...values,
  });
}

const open = { explorerUrl: 'https://explorer.example/btc', available: true, sellOpen: true };
const limits = { ...open, minVolume: 1, maxVolume: 1000000 };

test('asset dto keeps the key order of the API', () => {
  const dto = AssetDtoMapper.toDto(asset({}), open);

  assert.ok(dto instanceof AssetDto);
  assert.equal(
    JSON.stringify(dto),
    '{"id":113,"name":"BTC","chainId":null,"decimals":8,"explorerUrl":"https://explorer.example/btc",' +
      '"uniqueName":"Bitcoin/BTC","description":"Bitcoin","type":"Coin","category":"Public","dexName":"BTC",' +
      '"feeTier":"Tier1","comingSoon":false,"buyable":true,"sellable":true,"instantBuyable":true,' +
      '"instantSellable":true,"cardBuyable":false,"cardSellable":false,"blockchain":"Bitcoin","sortOrder":1}',
  );
});

test('asset dto drops undefined optional fields like JSON of the API', () => {
  const dto = AssetDtoMapper.toDto(
    asset({ name: 'USDT', description: undefined, dexName: undefined, sortOrder: undefined, decimals: undefined }),
    { available: true, sellOpen: true },
  );

  assert.equal(
    JSON.stringify(dto),
    '{"id":113,"name":"USDT","chainId":null,"uniqueName":"Bitcoin/BTC","type":"Coin","category":"Public",' +
      '"feeTier":"Tier2","comingSoon":false,"buyable":true,"sellable":true,"instantBuyable":true,' +
      '"instantSellable":true,"cardBuyable":false,"cardSellable":false,"blockchain":"Bitcoin"}',
  );
  assert.equal(dto.feeTier, FeeTier.TIER2);
});

test('asset dto keeps null optional fields as null like JSON of the API', () => {
  const dto = AssetDtoMapper.toDto(
    asset({ description: null, dexName: null, sortOrder: null, decimals: null } as unknown as Partial<Asset>),
    open,
  );

  assert.equal(
    JSON.stringify(dto),
    '{"id":113,"name":"BTC","chainId":null,"decimals":null,"explorerUrl":"https://explorer.example/btc",' +
      '"uniqueName":"Bitcoin/BTC","description":null,"type":"Coin","category":"Public","dexName":null,' +
      '"feeTier":"Tier1","comingSoon":false,"buyable":true,"sellable":true,"instantBuyable":true,' +
      '"instantSellable":true,"cardBuyable":false,"cardSellable":false,"blockchain":"Bitcoin","sortOrder":null}',
  );
});

test('asset dto closes buying and selling when the blockchain is not available', () => {
  const dto = AssetDtoMapper.toDto(asset({}), { ...open, available: false });

  assert.equal(dto.buyable, false);
  assert.equal(dto.sellable, false);
  assert.equal(dto.instantBuyable, false);
  assert.equal(dto.instantSellable, false);
});

test('asset dto closes selling when the blockchain is not in the sell list', () => {
  const dto = AssetDtoMapper.toDto(asset({}), { ...open, sellOpen: false });

  assert.equal(dto.buyable, true);
  assert.equal(dto.sellable, false);
  assert.equal(dto.instantSellable, true);
});

test('asset dto keeps the asset switches when they are off', () => {
  const dto = AssetDtoMapper.toDto(
    asset({ buyable: false, sellable: false, instantBuyable: false, instantSellable: false }),
    open,
  );

  assert.equal(dto.buyable, false);
  assert.equal(dto.sellable, false);
  assert.equal(dto.instantBuyable, false);
  assert.equal(dto.instantSellable, false);
});

test('asset detail dto converts the CHF limits with the asset price', () => {
  const dto = AssetDtoMapper.toDetailDto(asset({}), limits);

  assert.ok(dto instanceof AssetDetailDto);
  assert.equal(
    JSON.stringify(dto),
    '{"id":113,"name":"BTC","chainId":null,"decimals":8,"explorerUrl":"https://explorer.example/btc",' +
      '"uniqueName":"Bitcoin/BTC","description":"Bitcoin","type":"Coin","category":"Public","dexName":"BTC",' +
      '"feeTier":"Tier1","comingSoon":false,"buyable":true,"sellable":true,"instantBuyable":true,' +
      '"instantSellable":true,"cardBuyable":false,"cardSellable":false,"blockchain":"Bitcoin","sortOrder":1,' +
      '"limits":{"minVolume":0.00002,"maxVolume":20}}',
  );
});

test('asset detail dto has limits when only selling is open', () => {
  const dto = AssetDtoMapper.toDetailDto(asset({ buyable: false, approxPriceChf: 3 }), limits);

  assert.deepEqual(dto.limits, { minVolume: 0.33333, maxVolume: 333330 });
});

test('asset detail dto uses a price of 1 without a CHF price', () => {
  const dto = AssetDtoMapper.toDetailDto(asset({ approxPriceChf: undefined }), limits);

  assert.deepEqual(dto.limits, { minVolume: 1, maxVolume: 1000000 });
});

test('asset detail dto has zero limits when the asset is not tradable', () => {
  const dto = AssetDtoMapper.toDetailDto(asset({}), { ...limits, available: false });

  assert.deepEqual(dto.limits, { minVolume: 0, maxVolume: 0 });
});

test('asset dto passes a stored blockchain value outside the enum through unchanged', () => {
  // The column is varchar(256): stored data may hold a value the enum lacks.
  const stored = 'Talium' as string as Blockchain;
  assert.equal(Object.values(Blockchain).includes(stored), false);

  const dto = AssetDtoMapper.toDto(asset({ blockchain: stored }), open);
  const detail = AssetDtoMapper.toDetailDto(asset({ blockchain: stored }), limits);

  assert.equal(dto.blockchain, 'Talium');
  assert.equal(detail.blockchain, 'Talium');
  assert.ok(JSON.stringify(dto).endsWith('"blockchain":"Talium","sortOrder":1}'));
});

test('asset enums keep their values', () => {
  assert.deepEqual(Object.values(AssetType), ['Coin', 'Token', 'Custom', 'Custody', 'Pool', 'Presale']);
  assert.deepEqual(Object.values(AssetCategory), ['Public', 'Private']);
  assert.deepEqual(Object.values(FeeTier), ['Tier0', 'Tier1', 'Tier2', 'Tier3', 'Tier4']);
  assert.deepEqual(Object.values(Blockchain), [
    'Bitcoin',
    'Lightning',
    'Spark',
    'Arkade',
    'Firo',
    'Monero',
    'Zano',
    'Ethereum',
    'Sepolia',
    'BinanceSmartChain',
    'Optimism',
    'Arbitrum',
    'Polygon',
    'Base',
    'Haqq',
    'Liquid',
    'Arweave',
    'Cardano',
    'InternetComputer',
    'DeFiChain',
    'Railgun',
    'Solana',
    'Gnosis',
    'Plasma',
    'Tron',
    'Citrea',
    'CitreaTestnet',
    'BitcoinTestnet4',
    'BitcoinRegtest',
    'BinancePay',
    'KucoinPay',
    'Kraken',
    'Binance',
    'XT',
    'MEXC',
    'MaerkiBaumann',
    'Olkypay',
    'OlkyFrozen',
    'Checkout',
    'Sumixx',
    'Yapeal',
    'Frick',
    'PLoan',
    'BF',
  ]);
});
