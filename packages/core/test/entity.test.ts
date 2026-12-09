import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Entity, getMetadataArgsStorage } from 'typeorm';
import {
  AssetBase,
  AssetCategory,
  Blockchain,
  CoreEntity,
  CountryBase,
  FiatBase,
  LanguageBase,
  RealUnitNationality,
  RealUnitResidence,
} from '../src';

type ColumnSpec = [property: string, mode: string, options: Record<string, unknown>];

// The class and its parents, as TypeORM collects the columns of an entity.
function inheritanceTree(target: Function): Function[] {
  const tree: Function[] = [];
  for (let current = target; current !== Function.prototype; current = Object.getPrototypeOf(current)) {
    tree.push(current);
  }
  return tree;
}

// The column definitions as TypeORM records them for the class and its
// parents; a type inferred from the property type is shown by its
// constructor name.
function columnsOf(target: Function): ColumnSpec[] {
  return getMetadataArgsStorage()
    .filterColumns(inheritanceTree(target))
    .map((column) => {
      const options: Record<string, unknown> = { ...column.options };
      if (typeof options.type === 'function') options.type = options.type.name;
      return [column.propertyName, column.mode, options];
    });
}

const coreColumns: ColumnSpec[] = [
  ['id', 'regular', { type: 'Number', primary: true }],
  ['updated', 'updateDate', {}],
  ['created', 'createDate', {}],
];

test('core entity has a generated id and the two timestamps', () => {
  assert.deepEqual(columnsOf(CoreEntity), coreColumns);
  assert.deepEqual(getMetadataArgsStorage().generations.filter((generation) => generation.target === CoreEntity), [
    { target: CoreEntity, propertyName: 'id', strategy: 'increment' },
  ]);
  assert.equal(getMetadataArgsStorage().filterTables(CoreEntity).length, 0);
});

test('language base columns', () => {
  assert.deepEqual(columnsOf(LanguageBase), [
    ...coreColumns,
    ['symbol', 'regular', { unique: true, length: 10, type: 'String' }],
    ['name', 'regular', { length: 256, type: 'String' }],
    ['foreignName', 'regular', { length: 256, type: 'String' }],
    ['enable', 'regular', { default: true, type: 'Boolean' }],
  ]);
});

test('country base columns', () => {
  const flag = (value: boolean): Record<string, unknown> => ({ default: value, type: 'Boolean' });
  const optionalFlag = { nullable: true, type: 'Boolean' };

  assert.deepEqual(columnsOf(CountryBase), [
    ...coreColumns,
    ['symbol', 'regular', { unique: true, length: 10, type: 'String' }],
    ['symbol3', 'regular', { unique: true, length: 10, type: 'String' }],
    ['name', 'regular', { length: 256, type: 'String' }],
    ['foreignName', 'regular', { length: 256, nullable: true, type: 'String' }],
    ['dfxEnable', 'regular', flag(true)],
    ['dfxOrganizationEnable', 'regular', flag(false)],
    ['lockEnable', 'regular', flag(true)],
    ['ipEnable', 'regular', flag(true)],
    ['fatfEnable', 'regular', flag(true)],
    ['nationalityEnable', 'regular', flag(true)],
    ['nationalityStepEnable', 'regular', flag(true)],
    ['bankEnable', 'regular', flag(true)],
    ['cryptoEnable', 'regular', flag(true)],
    ['checkoutEnable', 'regular', flag(true)],
    ['realunitResidence', 'regular', { length: 32, default: RealUnitResidence.OTHER, type: 'String' }],
    ['realunitNationality', 'regular', { length: 32, default: RealUnitNationality.OK, type: 'String' }],
    ['realunitResidenceExisting', 'regular', optionalFlag],
    ['realunitNationalityExisting', 'regular', optionalFlag],
    ['realunitIpEnable', 'regular', optionalFlag],
    ['realunitIpExisting', 'regular', optionalFlag],
    ['realunitTaxEnable', 'regular', optionalFlag],
    ['realunitTaxExisting', 'regular', optionalFlag],
  ]);
});

test('fiat base columns', () => {
  const flag = (value: boolean): Record<string, unknown> => ({ default: value, type: 'Boolean' });

  assert.deepEqual(columnsOf(FiatBase), [
    ...coreColumns,
    ['name', 'regular', { unique: true, length: 256, type: 'String' }],
    ['buyable', 'regular', flag(false)],
    ['sellable', 'regular', flag(false)],
    ['cardBuyable', 'regular', flag(false)],
    ['cardSellable', 'regular', flag(false)],
    ['instantBuyable', 'regular', flag(false)],
    ['instantSellable', 'regular', flag(false)],
    ['refundEnabled', 'regular', flag(true)],
    ['approxPriceChf', 'regular', { type: 'float', nullable: true }],
  ]);
});

test('asset base columns', () => {
  const flag = (value: boolean): Record<string, unknown> => ({ default: value, type: 'Boolean' });
  const text = { length: 256, type: 'String' };
  const optionalText = { length: 256, nullable: true, type: 'String' };
  const price = { type: 'float', nullable: true };

  assert.deepEqual(columnsOf(AssetBase), [
    ...coreColumns,
    ['chainId', 'regular', { nullable: true, type: 'String' }],
    ['decimals', 'regular', { type: 'int', nullable: true }],
    ['name', 'regular', text],
    ['uniqueName', 'regular', text],
    ['description', 'regular', optionalText],
    ['type', 'regular', text],
    ['category', 'regular', { length: 256, default: AssetCategory.PUBLIC, type: 'String' }],
    ['dexName', 'regular', optionalText],
    ['buyable', 'regular', flag(true)],
    ['sellable', 'regular', flag(true)],
    ['cardBuyable', 'regular', flag(true)],
    ['cardSellable', 'regular', flag(true)],
    ['instantBuyable', 'regular', flag(true)],
    ['instantSellable', 'regular', flag(true)],
    ['refundEnabled', 'regular', flag(true)],
    ['paymentEnabled', 'regular', flag(false)],
    ['refEnabled', 'regular', flag(false)],
    ['comingSoon', 'regular', flag(false)],
    ['personalIbanEnabled', 'regular', flag(false)],
    ['blockchain', 'regular', { length: 256, default: Blockchain.BITCOIN, type: 'String' }],
    ['sortOrder', 'regular', { nullable: true, type: 'Number' }],
    ['approxPriceUsd', 'regular', price],
    ['approxPriceChf', 'regular', price],
    ['approxPriceEur', 'regular', price],
    ['financialType', 'regular', optionalText],
  ]);
});

test('a consumer entity inherits the columns and may add its own', () => {
  @Entity('language')
  class Language extends LanguageBase {}

  const [table] = getMetadataArgsStorage().filterTables(Language);
  assert.equal(table.name, 'language');
  assert.deepEqual(
    columnsOf(Language).map(([property]) => property),
    ['id', 'updated', 'created', 'symbol', 'name', 'foreignName', 'enable'],
  );
  assert.equal(getMetadataArgsStorage().filterTables(LanguageBase).length, 0);
});
