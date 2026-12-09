import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FiatBase, FiatDetailDto, FiatDto, FiatDtoMapper, FiatPaymentMethod } from '../src';

class Fiat extends FiatBase {}

function fiat(values: Partial<Fiat>): Fiat {
  return Object.assign(new Fiat(), {
    id: 2,
    name: 'EUR',
    buyable: true,
    sellable: true,
    cardBuyable: true,
    cardSellable: true,
    instantBuyable: true,
    instantSellable: false,
    refundEnabled: true,
    approxPriceChf: 0.9,
    ...values,
  });
}

const context = { minVolume: 1, maxVolume: 1000000, allowedIbanCountries: ['CH', 'DE'] };

test('fiat dto keeps the key order of the API and never offers cards', () => {
  const dto = FiatDtoMapper.toDto(fiat({}));

  assert.ok(dto instanceof FiatDto);
  assert.equal(
    JSON.stringify(dto),
    '{"id":2,"name":"EUR","buyable":true,"sellable":true,"cardBuyable":false,"cardSellable":false,' +
      '"instantBuyable":true,"instantSellable":false}',
  );
});

test('fiat detail dto converts the CHF limits with the fiat price', () => {
  const dto = FiatDtoMapper.toDetailDto(fiat({}), context);

  assert.ok(dto instanceof FiatDetailDto);
  assert.equal(
    JSON.stringify(dto),
    '{"id":2,"name":"EUR","buyable":true,"sellable":true,"cardBuyable":false,"cardSellable":false,' +
      '"instantBuyable":true,"instantSellable":false,' +
      '"limits":{"Bank":{"minVolume":1.11,"maxVolume":1111111.11},"Instant":{"minVolume":1.11,"maxVolume":1111111.11},' +
      '"Card":{"minVolume":0,"maxVolume":0}},"allowedIbanCountries":["CH","DE"]}',
  );
});

test('fiat detail dto has zero limits for what is not tradable', () => {
  const dto = FiatDtoMapper.toDetailDto(
    fiat({ buyable: false, sellable: false, instantBuyable: false, instantSellable: false }),
    { ...context, allowedIbanCountries: [] },
  );

  assert.equal(
    JSON.stringify(dto.limits),
    '{"Bank":{"minVolume":0,"maxVolume":0},"Instant":{"minVolume":0,"maxVolume":0},"Card":{"minVolume":0,"maxVolume":0}}',
  );
  assert.deepEqual(dto.allowedIbanCountries, []);
});

test('fiat detail dto counts sell-only and instant-sell-only as tradable', () => {
  const dto = FiatDtoMapper.toDetailDto(
    fiat({ buyable: false, sellable: true, instantBuyable: false, instantSellable: true }),
    context,
  );

  assert.deepEqual(dto.limits[FiatPaymentMethod.BANK], { minVolume: 1.11, maxVolume: 1111111.11 });
  assert.deepEqual(dto.limits[FiatPaymentMethod.INSTANT], { minVolume: 1.11, maxVolume: 1111111.11 });
});

test('fiat detail dto counts buy-only and instant-buy-only as tradable', () => {
  const dto = FiatDtoMapper.toDetailDto(
    fiat({ buyable: true, sellable: false, instantBuyable: true, instantSellable: false }),
    context,
  );

  assert.deepEqual(dto.limits[FiatPaymentMethod.BANK], { minVolume: 1.11, maxVolume: 1111111.11 });
  assert.deepEqual(dto.limits[FiatPaymentMethod.INSTANT], { minVolume: 1.11, maxVolume: 1111111.11 });
});

test('fiat detail dto uses a price of 1 without a CHF price', () => {
  const dto = FiatDtoMapper.toDetailDto(fiat({ name: 'CHF', approxPriceChf: undefined }), context);

  assert.deepEqual(dto.limits[FiatPaymentMethod.BANK], { minVolume: 1, maxVolume: 1000000 });
});

test('fiat payment methods keep their values', () => {
  assert.deepEqual(Object.values(FiatPaymentMethod), ['Bank', 'Instant', 'Card']);
});
