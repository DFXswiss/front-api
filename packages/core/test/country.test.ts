import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Entity } from 'typeorm';
import { COUNTRY_DTO_COLUMNS, CountryBase, CountryDto, CountryDtoMapper, RealUnitNationality, RealUnitResidence } from '../src';

@Entity('country')
class Country extends CountryBase {}

function country(values: Partial<Country>): Country {
  return Object.assign(new Country(), {
    id: 7,
    symbol: 'CH',
    symbol3: 'CHE',
    name: 'Switzerland',
    foreignName: 'Schweiz',
    dfxEnable: true,
    dfxOrganizationEnable: false,
    lockEnable: true,
    ipEnable: true,
    fatfEnable: true,
    nationalityEnable: true,
    nationalityStepEnable: true,
    bankEnable: true,
    cryptoEnable: true,
    checkoutEnable: true,
    realunitResidence: RealUnitResidence.OTHER,
    realunitNationality: RealUnitNationality.OK,
    ...values,
  });
}

test('country dto keeps the key order of the API', () => {
  const dto = CountryDtoMapper.entityToDto(country({ realunitIpEnable: true, realunitTaxExisting: false }));

  assert.ok(dto instanceof CountryDto);
  assert.equal(
    JSON.stringify(dto),
    '{"id":7,"symbol":"CH","symbol3":"CHE","name":"Switzerland","foreignName":"Schweiz","locationAllowed":true,' +
      '"ibanAllowed":true,"kycAllowed":true,"kycOrganizationAllowed":false,"nationalityAllowed":true,"bankAllowed":true,' +
      '"cardAllowed":true,"cryptoAllowed":true,"realunit":{"residence":"' +
      RealUnitResidence.OTHER +
      '","nationality":"' +
      RealUnitNationality.OK +
      '","residenceExisting":null,"nationalityExisting":null,"ipEnable":true,"ipExisting":null,"taxEnable":null,"taxExisting":false}}',
  );
});

const REALUNIT_NULLS =
  '{"residence":"' +
  RealUnitResidence.OTHER +
  '","nationality":"' +
  RealUnitNationality.OK +
  '","residenceExisting":null,"nationalityExisting":null,"ipEnable":null,"ipExisting":null,"taxEnable":null,"taxExisting":null}';

test('country dto returns null for every undefined optional realunit field', () => {
  const dto = CountryDtoMapper.entityToDto(
    country({
      realunitResidenceExisting: undefined,
      realunitNationalityExisting: undefined,
      realunitIpEnable: undefined,
      realunitIpExisting: undefined,
      realunitTaxEnable: undefined,
      realunitTaxExisting: undefined,
    }),
  );

  assert.equal(JSON.stringify(dto.realunit), REALUNIT_NULLS);
});

test('country dto returns null for every null optional realunit field', () => {
  const dto = CountryDtoMapper.entityToDto(
    country({
      realunitResidenceExisting: null,
      realunitNationalityExisting: null,
      realunitIpEnable: null,
      realunitIpExisting: null,
      realunitTaxEnable: null,
      realunitTaxExisting: null,
    } as unknown as Partial<Country>),
  );

  assert.equal(JSON.stringify(dto.realunit), REALUNIT_NULLS);
});

test('country dto combines the switches', () => {
  const [noDfx, noFatf, noBank] = CountryDtoMapper.entitiesToDto([
    country({ dfxEnable: false }),
    country({ fatfEnable: false, foreignName: undefined }),
    country({ bankEnable: false, checkoutEnable: false }),
  ]);

  assert.equal(noDfx.kycAllowed, false);
  assert.equal(noDfx.bankAllowed, false);
  assert.equal(noDfx.cardAllowed, true);
  assert.equal(noFatf.ibanAllowed, false);
  assert.equal(noFatf.cardAllowed, false);
  assert.equal(noFatf.bankAllowed, true);
  assert.equal(JSON.stringify(noFatf).includes('foreignName'), false);
  assert.equal(noBank.bankAllowed, false);
  assert.equal(noBank.cardAllowed, false);
});

test('country dto columns are the columns the mapper reads', () => {
  assert.deepEqual(COUNTRY_DTO_COLUMNS, [
    'id',
    'symbol',
    'symbol3',
    'name',
    'foreignName',
    'ipEnable',
    'fatfEnable',
    'dfxEnable',
    'dfxOrganizationEnable',
    'nationalityStepEnable',
    'bankEnable',
    'checkoutEnable',
    'cryptoEnable',
    'realunitResidence',
    'realunitNationality',
    'realunitResidenceExisting',
    'realunitNationalityExisting',
    'realunitIpEnable',
    'realunitIpExisting',
    'realunitTaxEnable',
    'realunitTaxExisting',
  ]);
});
