import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Entity } from 'typeorm';
import {
  COUNTRY_DTO_COLUMNS,
  CountryBase,
  CountryDto,
  CountryDtoMapper,
  CountryRealUnitDto,
  RealUnitNationality,
  RealUnitResidence,
} from '../src';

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
  assert.ok(dto.realunit instanceof CountryRealUnitDto);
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

// Each source flag gets its own on/off pattern over the four rows, so every
// pair of flags differs in at least one row and a swapped flag changes a JSON.
const FLAG_ROWS: { flags: Partial<Country>; allowed: string }[] = [
  {
    flags: {
      ipEnable: false,
      lockEnable: true,
      nationalityStepEnable: false,
      nationalityEnable: true,
      dfxEnable: false,
      bankEnable: true,
      cryptoEnable: false,
      fatfEnable: true,
      checkoutEnable: false,
      dfxOrganizationEnable: true,
    },
    allowed:
      '"locationAllowed":false,"ibanAllowed":true,"kycAllowed":false,"kycOrganizationAllowed":true,' +
      '"nationalityAllowed":false,"bankAllowed":false,"cardAllowed":false,"cryptoAllowed":false',
  },
  {
    flags: {
      ipEnable: false,
      lockEnable: false,
      nationalityStepEnable: false,
      nationalityEnable: true,
      dfxEnable: true,
      bankEnable: false,
      cryptoEnable: false,
      fatfEnable: true,
      checkoutEnable: true,
      dfxOrganizationEnable: false,
    },
    allowed:
      '"locationAllowed":false,"ibanAllowed":true,"kycAllowed":true,"kycOrganizationAllowed":false,' +
      '"nationalityAllowed":false,"bankAllowed":false,"cardAllowed":true,"cryptoAllowed":false',
  },
  {
    flags: {
      ipEnable: false,
      lockEnable: false,
      nationalityStepEnable: true,
      nationalityEnable: false,
      dfxEnable: false,
      bankEnable: true,
      cryptoEnable: true,
      fatfEnable: true,
      checkoutEnable: true,
      dfxOrganizationEnable: false,
    },
    allowed:
      '"locationAllowed":false,"ibanAllowed":true,"kycAllowed":false,"kycOrganizationAllowed":false,' +
      '"nationalityAllowed":true,"bankAllowed":false,"cardAllowed":true,"cryptoAllowed":true',
  },
  {
    flags: {
      ipEnable: true,
      lockEnable: false,
      nationalityStepEnable: false,
      nationalityEnable: false,
      dfxEnable: false,
      bankEnable: false,
      cryptoEnable: true,
      fatfEnable: false,
      checkoutEnable: false,
      dfxOrganizationEnable: true,
    },
    allowed:
      '"locationAllowed":true,"ibanAllowed":false,"kycAllowed":false,"kycOrganizationAllowed":true,' +
      '"nationalityAllowed":false,"bankAllowed":false,"cardAllowed":false,"cryptoAllowed":true',
  },
];

test('country dto maps each source flag to its own field', () => {
  for (const { flags, allowed } of FLAG_ROWS) {
    const dto = CountryDtoMapper.entityToDto(country(flags));

    assert.equal(
      JSON.stringify(dto),
      '{"id":7,"symbol":"CH","symbol3":"CHE","name":"Switzerland","foreignName":"Schweiz",' +
        allowed +
        ',"realunit":' +
        REALUNIT_NULLS +
        '}',
    );
  }
});

// Each optional realunit flag gets its own true/false/null pattern over the
// three rows and is false in one of them, so a swapped flag or a `||` in
// place of `?? null` changes a JSON.
const REALUNIT_ROWS: { flags: Partial<Country>; json: string }[] = [
  {
    flags: {
      realunitResidenceExisting: true,
      realunitNationalityExisting: false,
      realunitIpEnable: false,
      realunitIpExisting: undefined,
      realunitTaxEnable: true,
      realunitTaxExisting: undefined,
    },
    json: '"residenceExisting":true,"nationalityExisting":false,"ipEnable":false,"ipExisting":null,"taxEnable":true,"taxExisting":null',
  },
  {
    flags: {
      realunitResidenceExisting: false,
      realunitNationalityExisting: true,
      realunitIpEnable: undefined,
      realunitIpExisting: false,
      realunitTaxEnable: undefined,
      realunitTaxExisting: true,
    },
    json: '"residenceExisting":false,"nationalityExisting":true,"ipEnable":null,"ipExisting":false,"taxEnable":null,"taxExisting":true',
  },
  {
    flags: {
      realunitResidenceExisting: undefined,
      realunitNationalityExisting: undefined,
      realunitIpEnable: true,
      realunitIpExisting: true,
      realunitTaxEnable: false,
      realunitTaxExisting: false,
    },
    json: '"residenceExisting":null,"nationalityExisting":null,"ipEnable":true,"ipExisting":true,"taxEnable":false,"taxExisting":false',
  },
];

test('country dto maps each optional realunit flag to its own field and keeps false', () => {
  for (const { flags, json } of REALUNIT_ROWS) {
    const dto = CountryDtoMapper.entityToDto(country(flags));

    assert.equal(
      JSON.stringify(dto.realunit),
      '{"residence":"' + RealUnitResidence.OTHER + '","nationality":"' + RealUnitNationality.OK + '",' + json + '}',
    );
  }
});

test('realunit enums keep their values', () => {
  assert.deepEqual(Object.values(RealUnitResidence), ['Allowed', 'Sanction', 'Restricted', 'Other']);
  assert.deepEqual(Object.values(RealUnitNationality), ['Ok', 'Blocked', 'Exception']);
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
