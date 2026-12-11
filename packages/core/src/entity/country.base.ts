import { Column } from 'typeorm';
import { CoreEntity } from './core.entity';
import { RealUnitNationality, RealUnitResidence } from './realunit.enum';

// Public columns of a country. Consumers declare @Entity('country').
export abstract class CountryBase extends CoreEntity {
  @Column({ unique: true, length: 10 })
  symbol: string;

  @Column({ unique: true, length: 10 })
  symbol3: string;

  @Column({ length: 256 })
  name: string;

  @Column({ length: 256, nullable: true })
  foreignName?: string;

  @Column({ default: true })
  dfxEnable: boolean;

  @Column({ default: false })
  dfxOrganizationEnable: boolean;

  @Column({ default: true })
  lockEnable: boolean;

  @Column({ default: true })
  ipEnable: boolean;

  @Column({ default: true })
  fatfEnable: boolean;

  @Column({ default: true })
  nationalityEnable: boolean;

  @Column({ default: true })
  nationalityStepEnable: boolean;

  @Column({ default: true })
  bankEnable: boolean;

  @Column({ default: true })
  cryptoEnable: boolean;

  @Column({ default: true })
  checkoutEnable: boolean;

  @Column({ length: 32, default: RealUnitResidence.OTHER })
  realunitResidence: RealUnitResidence;

  @Column({ length: 32, default: RealUnitNationality.OK })
  realunitNationality: RealUnitNationality;

  @Column({ nullable: true })
  realunitResidenceExisting?: boolean;

  @Column({ nullable: true })
  realunitNationalityExisting?: boolean;

  @Column({ nullable: true })
  realunitIpEnable?: boolean;

  @Column({ nullable: true })
  realunitIpExisting?: boolean;

  @Column({ nullable: true })
  realunitTaxEnable?: boolean;

  @Column({ nullable: true })
  realunitTaxExisting?: boolean;
}
